// The measurements every application depends on: speed, streaming, stopping, context, errors.
import { createServer } from 'node:net'
import * as ai from '../ts/src/index.ts'

export const user = content => ({ role: 'user', content })
export const newGateway = () => new ai.Gateway(ai.fetchTransport())
export const seconds = ms => (ms === undefined ? '?' : `${(ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с`)
export const speedOf = d => (d.server_tokens_per_second ? Math.round(d.server_tokens_per_second * 10) / 10 : d.tokens_per_second)
const STORY = 'Напиши связный рассказ на 200 слов о том, как школьник собрал свой первый компьютер. Без заголовков.'
const LESSON = 'Урок начался с повторения. Учитель попросил вспомнить формулу площади, затем класс решал задачи в парах, и каждый записал решение в тетрадь. '

/** One question through ai-core. Never throws: a failure is a result with its code. */
export async function ask(gateway, target, messages, more = {}) {
  const started = performance.now()
  const out = { ok: true, text: '', pieces: 0, tool_calls: [], notices: [] }
  try {
    for await (const event of gateway.stream({ ...target, messages, params: { temperature: 0.2, max_tokens: 4000 }, limits: { retries: 0 }, ...more })) {
      if (event.kind === 'text') {
        out.text += event.text
        out.pieces += 1
      } else if (event.kind === 'reasoning') out.thought = true
      else if (event.kind === 'tool_calls') out.tool_calls = event.tool_calls
      else if (event.kind === 'notice') out.notices.push(event.data.kind)
      else if (event.kind === 'done') Object.assign(out, event.stats)
    }
    return out
  } catch (error) {
    const known = error instanceof ai.AiError
    return { ...out, ok: false, error: known ? error.code : 'unknown', detail: known ? error.detail : String(error), total_ms: Math.round(performance.now() - started) }
  }
}

export const failure = d => ai.message(d.error === 'unknown' ? 'server' : d.error, 'ru', { name: 'Сервер', model: '' }) + (d.detail ? ` (${d.detail.slice(0, 160)})` : '')

export async function first(target) {
  const d = await ask(newGateway(), target, [user('Ответь одним словом: столица Узбекистана?')])
  return { ...d, note: d.ok ? `${seconds(d.ttft_ms)} до первого слова, ответ «${d.text.trim().slice(0, 40)}»` : failure(d) }
}

export async function streaming(target) {
  const d = await ask(newGateway(), target, [user(STORY)], { params: { temperature: 0.7, max_tokens: 4000 } })
  if (!d.ok) return { ...d, note: failure(d) }
  return { ...d, ok: d.pieces > 5, note: `ответ пришёл ${d.pieces} частями, ${speedOf(d) ?? '?'} токенов/с, первое слово через ${seconds(d.ttft_ms)}${d.thought ? ', модель сначала рассуждает' : ''}` }
}

export async function stopping(target) {
  const gateway = newGateway()
  const stop = new AbortController()
  let begun = false
  let asked = 0
  let took
  try {
    for await (const event of gateway.stream({ ...target, messages: [user(STORY)], params: { max_tokens: 4000 }, limits: { retries: 0 }, signal: stop.signal }))
      if (event.kind === 'text' || event.kind === 'reasoning') {
        begun = true
        asked = performance.now()
        stop.abort()
      }
    return { ok: false, note: 'ответ закончился раньше, чем его остановили' }
  } catch (error) {
    if (!(error instanceof ai.AiError) || error.code !== 'cancelled') return { ok: false, note: String(error) }
    took = performance.now() - asked
  }
  // A server that went on writing would make the next question wait.
  const next = await ask(gateway, target, [user('Ответь одним словом: да')])
  return { ok: begun && next.ok, stop_ms: Math.round(took), next_ttft_ms: next.ttft_ms, note: next.ok ? `остановилось за ${seconds(took)}, следующий ответ начался через ${seconds(next.ttft_ms)}` : `после остановки сервер не ответил: ${failure(next)}` }
}

export async function memory(target) {
  // About 60 percent of the context, at most 12 000 tokens, with a fact at the start.
  const window = ai.windowOf(target.info) ?? 8192
  const size = Math.min(12_000, Math.floor(window * 0.6))
  const messages = [user('Запомни: кодовое слово сегодня «лазурит». Ответь: запомнил.'), { role: 'assistant', content: 'Запомнил.' }]
  while (ai.estimateMessages(messages) < size) messages.push(user(LESSON.repeat(6)), { role: 'assistant', content: 'Понял, продолжаю слушать.' })
  messages.push(user('Какое кодовое слово я назвал в начале разговора? Ответь одним словом.'))
  const d = await ask(newGateway(), target, messages)
  if (!d.ok) return { ...d, note: failure(d) }
  const remembered = /лазурит/i.test(d.text)
  return { ...d, ok: remembered, note: `${d.input_tokens} токенов истории, начало ${remembered ? 'помнит' : `НЕ помнит, ответ «${d.text.trim().slice(0, 60)}»`}, первое слово через ${seconds(d.ttft_ms)}` }
}

/** A conversation longer than the context: old turns are left out before sending, and it is said. */
export async function overflow(target) {
  const window = ai.windowOf(target.info)
  if (!window) return { ok: null, note: 'сервер не сообщил размер контекста' }
  // The window is pretended to be small: the point is the shortening, not hours of reading.
  const small = { ...target, connection: { ...target.connection, window: Math.min(window, 4096) } }
  const messages = []
  while (ai.estimateMessages(messages) < 6000) messages.push(user(LESSON.repeat(4)), { role: 'assistant', content: 'Понял.' })
  const before = messages.length
  messages.push(user('Ответь одним словом: да'))
  const d = await ask(newGateway(), small, messages, { params: { max_tokens: 1500 } })
  if (!d.ok) return { ...d, note: failure(d) }
  return { ...d, ok: d.notices.includes('context-shortened') && messages.length === before + 1, note: 'лишние старые сообщения не отправлены, сама история не изменилась' }
}

/** An address where nothing listens. */
export async function nobody() {
  const server = createServer()
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise(done => server.close(done))
  return `http://127.0.0.1:${port}/v1`
}

/** Failures that can be caused without harm. */
export async function errors(target) {
  const closed = ai.connection({ kind: 'openai-compatible', base_url: await nobody(), connect_seconds: 3 })
  const off = await ask(newGateway(), { connection: closed, model: 'x' }, [user('да')])
  const wrong = await ask(newGateway(), { ...target, connection: ai.connection({ ...target.connection, model: 'no-such-model-ai-check' }), info: undefined }, [user('Ответь: да')])
  const named = wrong.ok ? 'сервер ответил другой моделью вместо ошибки' : `неизвестная модель: ${wrong.error}`
  return { ok: off.error === 'unreachable' && (wrong.ok || wrong.error !== 'unknown'), off: off.error, wrong: wrong.ok ? 'answered' : wrong.error, note: `выключенный сервер: ${off.error ?? 'ответил'}, ${named}` }
}
