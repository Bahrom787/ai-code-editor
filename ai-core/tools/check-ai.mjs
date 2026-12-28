// Checks the AI servers on this computer and measures real models. Run it on the PC where LM Studio
// or Magnitude is installed: double-click check-ai.cmd, or
//
//   node ai-core/tools/check-ai.mjs [options]
//
//   --list               only say what is running and which models there are
//   --server <kind>      lmstudio, magnitude or ollama (default: every one that answers)
//   --url <address>      where that server is, if not at the usual address
//   --model <id>         which model to measure (default: the loaded ones; asks when none is loaded)
//   --all                measure every text model of the server, one after another
//   --quick              skip the long conversation and the simultaneous requests
//   --out <folder>       where to put the report (default: ai-core/reports)
//   --allow-stand-in     for automatic tests: accept the test server, and mark the report as not real
//
// It downloads nothing and changes no settings. Keys are read from LM_API_TOKEN and
// MAGNITUDE_API_KEY and never written anywhere.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Нужен Node.js 22.18 или новее, у вас ${process.versions.node}. Установщик: https://nodejs.org`)
  process.exit(2)
}
const ai = await import('../ts/src/index.ts')

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = name => (flag(name) ? args[args.indexOf(name) + 1] : undefined)
const run = promisify(execFile)
const say = (text = '') => console.log(text)
const gb = bytes => Math.round((bytes / 1024 ** 3) * 10) / 10

// ---------- the test server is not a model ----------
let standIn = false
const watched = async (url, init) => {
  const response = await fetch(url, init)
  if (response.headers.get('x-ai-core-stand-in')) standIn = true
  return response
}
const gateway = new ai.Gateway(ai.fetchTransport(watched))

// ---------- this computer ----------
async function graphics() {
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,driver_version,temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 5000 })
    return stdout.trim().split(/\r?\n/).map(line => {
      const [name, total, used, driver, temperature] = line.split(',').map(s => s.trim())
      return { name, total_gb: Math.round(Number(total) / 102.4) / 10, used_gb: Math.round(Number(used) / 102.4) / 10, driver, temperature: Number(temperature) }
    })
  } catch {
    return [] // no NVIDIA card, or its tool is not installed
  }
}
const memory = () => ({ total_gb: gb(os.totalmem()), free_gb: gb(os.freemem()) })

function warnings(info, before) {
  const out = []
  if (before.ram.free_gb < 4) out.push(`Свободно всего ${before.ram.free_gb} ГБ оперативной памяти: закройте лишние программы.`)
  const free = before.gpu[0] ? before.gpu[0].total_gb - before.gpu[0].used_gb : null
  if (info.size_bytes && free !== null && !info.loaded && gb(info.size_bytes) > free)
    out.push(`Модель занимает ${gb(info.size_bytes)} ГБ, а свободной видеопамяти ${Math.round(free * 10) / 10} ГБ: часть слоёв уйдёт в оперативную память, и ответы будут медленнее.`)
  if (info.context_loaded && info.context_loaded < 8192) out.push(`Модель загружена с контекстом ${info.context_loaded}: для документов и длинных чатов этого мало.`)
  return out
}

// ---------- measuring ----------
const user = content => ({ role: 'user', content })
const HISTORY = 'Напиши связный рассказ на 200 слов о том, как школьник собрал свой первый компьютер. Без заголовков.'
const paragraph = 'Урок начался с повторения. Учитель попросил вспомнить формулу площади, затем класс решал задачи в парах, и каждый записал решение в тетрадь. '

async function ask(target, messages, more = {}) {
  const started = performance.now()
  try {
    const done = await gateway.complete({ ...target, messages, params: { temperature: 0.2, max_tokens: 1500 }, limits: { retries: 0 }, ...more })
    return { ok: true, text: done.text, reasoning: done.reasoning.length, notices: done.notices, ...done.stats }
  } catch (error) {
    const known = error instanceof ai.AiError
    return { ok: false, error: known ? error.code : 'unknown', detail: known ? error.detail : String(error), total_ms: Math.round(performance.now() - started) }
  }
}

async function cancelled(target) {
  const stop = new AbortController()
  const messages = [user(HISTORY)]
  let first = false
  try {
    for await (const event of gateway.stream({ ...target, messages, params: { max_tokens: 2000 }, limits: { retries: 0 }, signal: stop.signal }))
      if (event.kind === 'text' || event.kind === 'reasoning') {
        first = true
        stop.abort()
      }
    return { ok: false, detail: 'ответ закончился раньше, чем его остановили' }
  } catch (error) {
    if (!(error instanceof ai.AiError) || error.code !== 'cancelled') return { ok: false, detail: String(error) }
  }
  // The server is free again when the next short question is answered soon.
  const next = await ask(target, [user('Ответь одним словом: да')])
  return { ok: first && next.ok, next_ttft_ms: next.ttft_ms }
}

async function longConversation(target, window) {
  // Fills about 60 percent of the context, at most 12 000 tokens, and hides a fact at the start.
  const tokens = Math.min(12_000, Math.floor((window ?? 8192) * 0.6))
  const messages = [user('Запомни: кодовое слово сегодня «лазурит». Ответь: запомнил.'), { role: 'assistant', content: 'Запомнил.' }]
  while (ai.estimateMessages(messages) < tokens) messages.push(user(paragraph.repeat(6)), { role: 'assistant', content: 'Понял, продолжаю слушать.' })
  messages.push(user('Какое кодовое слово я назвал в начале разговора? Ответь одним словом.'))
  const done = await ask(target, messages)
  return { ...done, turns: messages.length, remembered: done.ok && /лазурит/i.test(done.text) }
}

async function together(target, count) {
  const started = performance.now()
  const each = await Promise.all(Array.from({ length: count }, (_, i) => ask({ ...target, info: { ...target.info, parallel: count } }, [user(`Напиши три предложения о числе ${i + 2}.`)])))
  const seconds = (performance.now() - started) / 1000
  const tokens = each.reduce((n, d) => n + (d.output_tokens ?? 0), 0)
  return { ok: each.every(d => d.ok), count, seconds: Math.round(seconds * 10) / 10, tokens_per_second_total: Math.round((tokens / seconds) * 10) / 10, slowest_ttft_ms: Math.max(...each.map(d => d.ttft_ms ?? 0)), errors: each.filter(d => !d.ok).map(d => d.error) }
}

const figures = d =>
  d.ok
    ? `первый токен ${(d.ttft_ms / 1000).toFixed(2)} с, ${d.tokens_per_second ?? '—'} ток/с${d.server_tokens_per_second ? ` (по данным сервера ${Math.round(d.server_tokens_per_second * 10) / 10})` : ''}, ${d.output_tokens} токенов за ${(d.total_ms / 1000).toFixed(1)} с`
    : `ошибка: ${ai.AiError ? ai.message(d.error, 'ru', { name: 'Сервер' }) : d.error} ${d.detail ?? ''}`

async function measure(connection, key, info) {
  const before = { ram: memory(), gpu: await graphics() }
  const target = { connection: ai.connection({ kind: connection.kind, base_url: connection.base_url, model: info.id, first_token_seconds: 900 }), key, info }
  const result = { server: connection.name, kind: connection.kind, model: info, before, warnings: warnings(info, before), tests: {} }
  say(`\n${connection.name}: ${info.name ?? info.id}`)
  for (const w of result.warnings) say(`  Внимание: ${w}`)
  const step = async (name, title, work, show) => {
    process.stdout.write(`  ${title}... `)
    result.tests[name] = await work()
    say(show(result.tests[name]))
  }
  await step('first', 'Первый запрос (модель может загружаться)', () => ask(target, [user('Ответь одним словом: столица Узбекистана?')]), figures)
  if (!result.tests.first.ok) return result
  const [fresh] = (await gateway.models(target.connection, key, { model: info.id }).catch(() => [])).filter(m => m.id === info.id)
  if (fresh) result.model = target.info = fresh
  result.loaded = { ram: memory(), gpu: await graphics() }
  await step('speed', 'Скорость на тексте в 200 слов', () => ask(target, [user(HISTORY)], { params: { temperature: 0.7, max_tokens: 1500 } }), figures)
  await step('again', 'Тот же вопрос ещё раз', () => ask(target, [user(HISTORY)], { params: { temperature: 0.7, max_tokens: 1500 } }), figures)
  await step('json', 'Ответ в виде JSON по схеме', async () => {
    const schema = { type: 'object', properties: { city: { type: 'string' }, population_millions: { type: 'number' } }, required: ['city', 'population_millions'], additionalProperties: false }
    const done = await ask(target, [user('Город: Ташкент. Верни JSON с полями city и population_millions.')], { schema, params: { max_tokens: 1500 } })
    let valid = false
    try {
      const v = ai.parseJsonAnswer(done.text ?? '')
      valid = typeof v.city === 'string' && typeof v.population_millions === 'number'
    } catch { /* not JSON */ }
    return { ...done, valid }
  }, d => (d.valid ? 'подходит' : `не подходит. ${figures(d)}`))
  await step('tools', 'Вызов инструмента', async () => {
    let called = null
    try {
      const done = await gateway.complete({ ...target, messages: [user('Добавь задачу «купить тетради» на завтра.')], limits: { retries: 0 }, params: { max_tokens: 1500 },
        tools: [{ name: 'add_task', description: 'Adds a task to the list', parameters: { type: 'object', properties: { title: { type: 'string' }, day: { type: 'string' } }, required: ['title'] } }] })
      called = done.tool_calls[0] ?? null
    } catch (error) {
      return { ok: false, error: error.code ?? String(error) }
    }
    return { ok: called?.name === 'add_task' && typeof called.arguments.title === 'string', called }
  }, d => (d.ok ? 'модель вызвала нужный инструмент' : 'модель инструмент не вызвала'))
  await step('cancel', 'Остановка ответа', () => cancelled(target), d => (d.ok ? `работает, следующий ответ начался через ${(d.next_ttft_ms / 1000).toFixed(2)} с` : `не подтверждена ${d.detail ?? ''}`))
  if (!flag('--quick')) {
    const window = ai.windowOf(target.info)
    await step('long', 'Длинный разговор', () => longConversation(target, window), d => (d.ok ? `${d.input_tokens} токенов на входе, ${d.remembered ? 'начало помнит' : 'начало НЕ помнит'}, ${figures(d)}` : figures(d)))
    await step('together', 'Три запроса сразу, как от трёх приложений', () => together(target, 3), d => (d.ok ? `за ${d.seconds} с, вместе ${d.tokens_per_second_total} ток/с, самый долгий первый токен ${(d.slowest_ttft_ms / 1000).toFixed(2)} с` : `ошибки: ${d.errors.join(', ')}`))
  }
  result.after = { ram: memory(), gpu: await graphics() }
  for (const [name, test] of Object.entries(result.tests)) if (typeof test.text === 'string') result.tests[name] = { ...test, text: test.text.slice(0, 300) }
  return result
}

// ---------- what is running ----------
const KEYS = { lmstudio: process.env.LM_API_TOKEN, magnitude: process.env.MAGNITUDE_API_KEY }
const HINTS = {
  lmstudio: 'Откройте вкладку Developer и включите Start server (порт 1234).',
  magnitude: 'Запустите программу, её сервер включается сам (порт 10100).',
  ollama: 'Запустите программу (порт 11434).',
}
const wanted = value('--server') ? [value('--server')] : ['lmstudio', 'magnitude', 'ollama']

say('Проверка локального ИИ. Ничего не скачивается, настройки не меняются.')
const computer = { cpu: os.cpus()[0]?.model.trim(), threads: os.cpus().length, os: `${os.type()} ${os.release()}`, ram: memory(), gpu: await graphics() }
say(`Компьютер: ${computer.cpu}, память ${computer.ram.total_gb} ГБ (свободно ${computer.ram.free_gb}), ${computer.gpu.map(g => `${g.name} ${g.total_gb} ГБ (занято ${g.used_gb})`).join(', ') || 'видеокарта NVIDIA не найдена'}`)

const results = []
const servers = []
for (const kind of wanted) {
  const connection = ai.connection({ kind, base_url: value('--url') ?? '', connect_seconds: 3 })
  const status = await gateway.check(connection, KEYS[kind])
  servers.push({ kind, state: status.state, models: status.models.length, error: status.error?.code })
  if (status.state === 'offline') {
    say(`\n${connection.name}: не отвечает. ${HINTS[kind] ?? ''}`)
    continue
  }
  if (standIn && !flag('--allow-stand-in')) {
    say(`\nПо адресу ${connection.base_url} отвечает тестовый сервер, а не модель. Его ответы не измеряются.`)
    process.exit(3)
  }
  if (status.error) {
    say(`\n${connection.name}: ${ai.message(status.error, 'ru', { name: connection.name })}`)
    continue
  }
  const models = status.models.filter(m => m.text !== false)
  say(`\n${connection.name}: работает, моделей ${models.length}`)
  models.slice(0, 40).forEach((m, i) => {
    const facts = [m.loaded ? 'загружена' : null, ai.windowOf(m) ? `контекст ${ai.windowOf(m)}` : m.context_max ? `контекст до ${m.context_max}` : null, m.quantization, m.size_bytes ? `${gb(m.size_bytes)} ГБ` : null, m.images ? 'изображения' : null, m.tools ? 'инструменты' : null]
    say(`  ${i + 1}. ${m.id}${facts.some(Boolean) ? ` (${facts.filter(Boolean).join(', ')})` : ''}`)
  })
  if (flag('--list')) continue
  let chosen = value('--model') ? models.filter(m => m.id === value('--model')) : flag('--all') ? models : models.filter(m => m.loaded)
  if (value('--model') && !chosen.length) say(`  Модели «${value('--model')}» на этом сервере нет.`)
  if (!chosen.length && !value('--model') && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await rl.question('  Ни одна модель не загружена. Номер модели для проверки (Enter: пропустить): ')
    rl.close()
    chosen = models[Number(answer) - 1] ? [models[Number(answer) - 1]] : []
  }
  for (const m of chosen) results.push(await measure(connection, KEYS[kind], m))
}

// ---------- the report ----------
const time = new Date().toISOString()
const cell = (d, f) => (d?.ok ? f(d) : d ? `ошибка (${d.error ?? 'нет'})` : 'не проверялось')
const row = r => {
  const t = r.tests
  const g = r.after?.gpu[0] ?? r.loaded?.gpu[0]
  return `| ${r.server} | ${r.model.id} | ${r.model.quantization ?? '?'} | ${ai.windowOf(r.model) ?? '?'} | ${cell(t.first, d => `${(d.ttft_ms / 1000).toFixed(2)} с`)} | ${cell(t.again, d => `${(d.ttft_ms / 1000).toFixed(2)} с`)} | ${cell(t.speed, d => `${d.server_tokens_per_second ? Math.round(d.server_tokens_per_second * 10) / 10 : d.tokens_per_second ?? '?'}`)} | ${cell(t.together, d => d.tokens_per_second_total)} | ${t.json?.valid ? 'да' : t.json ? 'нет' : '?'} | ${t.tools?.ok ? 'да' : t.tools ? 'нет' : '?'} | ${t.long ? (t.long.remembered ? 'да' : 'нет') : '?'} | ${t.cancel?.ok ? 'да' : 'нет'} | ${g ? `${g.used_gb} из ${g.total_gb} ГБ` : '?'} |`
}
const report = `# Проверка локального ИИ, ${time.slice(0, 16).replace('T', ' ')} UTC
${standIn ? '\n**ЭТО ТЕСТОВЫЙ СЕРВЕР, НЕ МОДЕЛЬ. Числа ниже ничего не говорят о настоящем ИИ.**\n' : ''}
Компьютер: ${computer.cpu}, ${computer.ram.total_gb} ГБ памяти, ${computer.gpu.map(g => `${g.name} ${g.total_gb} ГБ, драйвер ${g.driver}`).join(', ') || 'видеокарта NVIDIA не найдена'}, ${computer.os}.

Серверы: ${servers.map(s => `${s.kind}: ${s.state}, моделей ${s.models}`).join('; ')}.

| Сервер | Модель | Квантование | Контекст | Первый токен при первом запросе | Первый токен потом | Токенов в секунду | Трое сразу, ток/с вместе | JSON | Инструменты | Помнит начало | Остановка | Видеопамять |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
${results.map(row).join('\n') || '| нет измерений | | | | | | | | | | | | |'}

Скорость взята у сервера, если он её сообщает, иначе измерена от первого до последнего токена.
${results.flatMap(r => r.warnings.map(w => `- ${r.model.id}: ${w}`)).join('\n')}
`
if (!flag('--list')) {
  const folder = value('--out') ?? fileURLToPath(new URL('../reports', import.meta.url))
  mkdirSync(folder, { recursive: true })
  const name = join(folder, `ai-check-${time.replace(/[:.]/g, '-').slice(0, 19)}`)
  writeFileSync(`${name}.md`, report)
  writeFileSync(`${name}.json`, JSON.stringify({ time, stand_in: standIn, computer, servers, results }, null, 2))
  say(`\nОтчёт: ${name}.md\nВ отчёте нет ключей и ваших данных, его можно прислать.`)
}
process.exitCode = servers.every(s => s.state === 'offline') ? 1 : results.some(r => !r.tests.first.ok) ? 1 : 0
