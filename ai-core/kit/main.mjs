// One check of real models for all applications. Built into one file, check-ai.cmd: see build.mjs.
//
//   check-ai.cmd [options]
//
//   --server <kind>      only lmstudio, magnitude or ollama (default: every one that answers)
//   --url <address>      where that server is, if not at the usual address
//   --model <id>         which model to check (default: the loaded one, then Qwen4 35B-A3B)
//   --quick              skip the long conversation and Aether's tasks
//   --list               only say what is running
//   --out <folder>       where to put the report (default: Downloads)
//   --allow-stand-in     for automatic tests: accept the test server, and mark the report as not real
//
// Downloads nothing, changes no settings, talks only to this computer.
import * as spy from './spy.mjs' // first: it stands between every client and the network
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { promisify } from 'node:util'
import * as ai from '../ts/src/index.ts'
import { APPS, HOW, together } from './apps.mjs'
import * as m from './measure.mjs'
import { clean, write } from './report.mjs'

const args = process.argv.slice(process.env.KIT_FILE ? 1 : 2) // check-ai.cmd starts it with `node -e`
const flag = name => args.includes(name)
const value = name => (flag(name) ? args[args.indexOf(name) + 1] : undefined)
const run = promisify(execFile)
const say = (text = '') => console.log(text)
const gb = bytes => Math.round((bytes / 1024 ** 3) * 10) / 10

async function ask(question) {
  if (!process.stdin.isTTY) return ''
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(question)
  rl.close()
  return answer.trim()
}

// ---------- this computer ----------
async function graphics() {
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,driver_version', '--format=csv,noheader,nounits'], { timeout: 5000 })
    return stdout.trim().split(/\r?\n/).map(line => {
      const [name, total, used, driver] = line.split(',').map(s => s.trim())
      return { name, total_gb: Math.round(Number(total) / 102.4) / 10, used_gb: Math.round(Number(used) / 102.4) / 10, driver }
    })
  } catch {
    return [] // no NVIDIA card, or its tool is not installed
  }
}
const load = async () => ({ ram_free_gb: gb(os.freemem()), gpu: await graphics() })

// ---------- one model ----------
async function check(connection, key, listed, facts) {
  const target = { connection: ai.connection({ kind: connection.kind, base_url: connection.base_url, model: listed.id, first_token_seconds: 900 }), key, info: listed }
  const result = { server: connection.name, kind: connection.kind, model: listed, before: await load(), base: [], apps: [], privacy: [] }
  facts.results.push(result)
  say(`\n${connection.name}, модель ${listed.id}`)
  const free = result.before.gpu[0] ? result.before.gpu[0].total_gb - result.before.gpu[0].used_gb : null
  if (!listed.loaded && listed.size_bytes && free !== null && gb(listed.size_bytes) > free)
    say(`  Модель занимает ${gb(listed.size_bytes)} ГБ, свободно ${Math.round(free * 10) / 10} ГБ видеопамяти. Часть ляжет в обычную память, ответы будут медленнее.`)

  const show = c => say(`  ${c.ok === null ? '·' : c.ok ? '✓' : '✗'} ${c.name}${c.note ? `: ${c.note}` : ''}`)
  const step = async (list, name, work) => {
    process.stdout.write(process.stdout.isTTY ? `  … ${name}\r` : '')
    let done
    try {
      done = await work()
    } catch (error) {
      done = { ok: false, note: `проверка сломалась: ${error?.message ?? error}` }
    }
    if (process.stdout.isTTY) process.stdout.write('\x1b[2K')
    const entry = { name, ...done, text: done.text?.slice(0, 200) }
    list.push(entry)
    show(entry)
    return entry
  }

  const first = await step(result.base, 'Первый ответ', () => m.first(target))
  if (!first.ok) return
  // Now that the model is loaded the server knows its context.
  const fresh = (await m.newGateway().models(target.connection, key, { model: listed.id }).catch(() => [])).find(x => x.id === listed.id)
  if (fresh) result.model = target.info = fresh
  result.loaded = await load()
  await step(result.base, 'Ответ по частям и скорость', () => m.streaming(target))
  await step(result.base, 'Остановка ответа', () => m.stopping(target))
  await step(result.base, 'Слишком длинный разговор', () => m.overflow(target))
  await step(result.base, 'Ошибки', () => m.errors(target))
  if (!flag('--quick')) await step(result.base, 'Память о начале длинного разговора', () => m.memory(target))

  for (const app of APPS) {
    say(`  ${app.name}`)
    process.stdout.write(process.stdout.isTTY ? '  … спрашиваю модель\r' : '')
    let done
    try {
      done = await app.run(target, { quick: flag('--quick') })
    } catch (error) {
      done = { checks: [{ name: 'Проверка', ok: false, note: `сломалась: ${error?.message ?? error}` }] }
    }
    if (process.stdout.isTTY) process.stdout.write('\x1b[2K')
    result.apps.push({ id: app.id, name: app.name, pr: app.pr, how: HOW[app.how], checks: done.checks, answer: done.answer?.slice(0, 600) })
    done.checks.forEach(c => show({ ...c, name: `  ${c.name}` }))
  }
  await step(result.base, 'Шесть приложений одновременно', () => together(target))
  await step(result.privacy, 'Сервер не виден другим устройствам без ключа', () => exposed(connection))
  result.after = await load()
}

/** Whether the server answers at this computer's address in the home network. */
async function exposed(connection) {
  const own = Object.values(os.networkInterfaces()).flat().filter(i => i && !i.internal && i.family === 'IPv4').map(i => i.address)
  const url = new URL(`${connection.base_url}/models`)
  for (const address of own) {
    url.hostname = address
    spy.allow(url.href)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return { ok: false, note: `${connection.name} отвечает без ключа всем, кто в вашей сети. Если это не нужно, выключите доступ по сети в его настройках` }
    } catch {
      // Not reachable there: as it should be.
    }
  }
  return { ok: true, note: '' }
}

// ---------- which model ----------
const QWEN = /qwen[-_ ./]*4.*35b/i
function choose(models) {
  if (value('--model')) return models.find(x => x.id === value('--model'))
  const loaded = models.filter(x => x.loaded)
  return loaded.find(x => QWEN.test(x.id)) ?? loaded[0] ?? models.find(x => QWEN.test(x.id)) ?? (models.length === 1 ? models[0] : undefined)
}

const HINTS = {
  lmstudio: 'откройте вкладку Developer и включите сервер (Start server)',
  magnitude: 'запустите программу, сервер включится сам',
  ollama: 'запустите программу, если пользуетесь ей',
}
const keys = { lmstudio: process.env.LM_API_TOKEN, magnitude: process.env.MAGNITUDE_API_KEY }

const facts = { version: KIT.version, commits: KIT.commits, results: [], servers: [] }
let saved = false
function save() {
  if (saved || flag('--list')) return
  saved = true
  facts.standIn = spy.seen.standIn
  facts.requests = spy.seen.requests
  facts.refused = spy.seen.refused
  const home = os.homedir()
  const folder = value('--out') ?? [join(home, 'Downloads'), join(home, 'Desktop'), home].find(existsSync)
  mkdirSync(folder, { recursive: true })
  const now = new Date()
  const two = n => String(n).padStart(2, '0')
  const file = join(folder, `ai-check-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.md`)
  writeFileSync(file, clean(write(facts, now), Object.values(keys)))
  say(`\nОтчёт готов: ${file}\nПришлите этот файл. В нём нет ключей, имени пользователя и ваших данных.`)
  if (process.platform === 'win32' && !process.env.CI) execFile('explorer.exe', [`/select,${file}`], () => {})
}
process.on('SIGINT', () => {
  say('\nПроверка остановлена.')
  save()
  process.exit(130)
})

async function main() {
  say(`Проверка ИИ для шести приложений, версия ${KIT.version}`)
  say('Ничего не скачивается, настройки не меняются, запросы не уходят с этого компьютера.\n')
  facts.computer = { cpu: os.cpus()[0]?.model.trim(), threads: os.cpus().length, os: `${os.type()} ${os.release()}`, ram_gb: gb(os.totalmem()), ...(await load()) }
  const c = facts.computer
  say(`Компьютер: ${c.cpu}, ${c.ram_gb} ГБ памяти, ${c.gpu.map(g => `${g.name} ${g.total_gb} ГБ`).join(', ') || 'видеокарта NVIDIA не найдена'}`)
  if (value('--url')) {
    spy.allow(value('--url'))
    facts.elsewhere = ai.networkOfUrl(value('--url')) !== 'this-device'
  }

  const ready = []
  for (const kind of value('--server') ? [value('--server')] : ['lmstudio', 'magnitude', 'ollama']) {
    const connection = ai.connection({ kind, base_url: value('--url') ?? '', connect_seconds: 3 })
    let status = await m.newGateway().check(connection, keys[kind])
    if (status.state === 'unauthorized' && !keys[kind]) {
      keys[kind] = await ask(`${connection.name} просит ключ. Вставьте его (в отчёт он не попадёт) или нажмите Enter: `)
      if (keys[kind]) status = await m.newGateway().check(connection, keys[kind])
    }
    const models = status.models.filter(x => x.text !== false)
    facts.servers.push({ name: connection.name, state: status.state, models: models.length, error: status.error?.code })
    if (spy.seen.standIn && !flag('--allow-stand-in')) {
      say('Отвечает тестовый сервер, а не модель. Его ответы не проверяются.')
      return 3
    }
    if (status.error) say(`${connection.name}: ${status.state === 'offline' ? `не отвечает (${HINTS[kind]})` : ai.message(status.error, 'ru', { name: connection.name })}`)
    else {
      say(`${connection.name}: работает, моделей ${models.length}`)
      ready.push({ connection, models, key: keys[kind] })
    }
  }
  if (flag('--list')) return ready.length ? 0 : 1
  if (!ready.length) {
    say('\nНе отвечает ни одна программа с моделями. Запустите LM Studio или Magnitude, загрузите модель и откройте этот файл ещё раз.')
    return 1
  }

  for (const [i, { connection, models, key }] of ready.entries()) {
    let model = choose(models)
    if (!model && !value('--model')) {
      say(`\n${connection.name}: какую модель проверить?`)
      models.slice(0, 40).forEach((x, n) => say(`  ${n + 1}. ${x.id}`))
      model = models[Number(await ask('Номер (Enter: пропустить): ')) - 1]
    }
    if (!model) {
      say(`\n${connection.name}: модель не выбрана, пропускаю.`)
      continue
    }
    if (i > 0 && facts.results.length) await ask(`\nВыгрузите модель в ${ready[i - 1].connection.name}, иначе двум не хватит видеопамяти. Потом нажмите Enter. `)
    await check(connection, key, model, facts)
  }
  save()
  const failed = facts.results.flatMap(r => [...r.base, ...r.privacy, ...r.apps.flatMap(a => a.checks)]).filter(x => x.ok === false).length
  say(failed ? `Не прошло проверок: ${failed}. Это видно в отчёте, исправлять самому ничего не нужно.` : 'Все проверки прошли.')
  return facts.results.length && facts.results.every(r => r.base[0]?.ok) ? 0 : 1
}
main().then(code => (process.exitCode = code)).catch(error => {
  say(`\nПроверка сломалась: ${error?.stack ?? error}`)
  save()
  process.exitCode = 1
})
