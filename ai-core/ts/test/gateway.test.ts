/**
 * The gateway against the stand-in server, over real sockets. The stand-in has no model: these tests
 * check addresses, streaming, failures and limits, never the quality of an answer.
 */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as ai from '../src/index.ts'

let server = ''
let process_: ChildProcess
let waits: number[] = []
let gateway: ai.Gateway

before(async () => {
  process_ = spawn(process.execPath, [fileURLToPath(new URL('../../testkit/stand-in-server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] })
  const line = await new Promise<string>(resolve => process_.stdout!.once('data', d => resolve(String(d))))
  server = `http://127.0.0.1:${line.trim().split(' ')[1]}`
})
after(() => process_.kill())
beforeEach(async () => {
  await fetch(`${server}/__reset`)
  waits = []
  gateway = new ai.Gateway(ai.fetchTransport(), { sleep: async s => void waits.push(s) })
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const log = async (): Promise<any> => (await fetch(`${server}/__log`)).json()
type More = Partial<ai.ChatRequest> & { at?: string; kind?: string; settings?: Partial<ai.ConnectionSettings>; text?: string }
function ask(model = 'ok', { at = server, kind = 'lmstudio', settings, text = 'Привет', ...more }: More = {}): ai.ChatRequest {
  return { connection: ai.connection({ kind, base_url: at, model, ...settings }), messages: [{ role: 'user', content: text }], consent: true, key: 'k', ...more }
}
const failure = async (request: ai.ChatRequest): Promise<ai.AiError> => {
  const got = await gateway.complete(request).then(() => null, (e: unknown) => e)
  assert.ok(got instanceof ai.AiError, String(got))
  return got
}
const settle = () => new Promise(r => setTimeout(r, 200))

for (const kind of ['lmstudio', 'magnitude', 'ollama', 'openai-compatible', 'anthropic', 'gemini'])
  test(`${kind} answers`, async () => {
    const done = await gateway.complete(ask('ok', { kind }))
    assert.equal(done.text, 'Это ответ тестового сервера, не модели.')
    assert.ok(done.stats.output_tokens === 6 && done.stats.tokens_counted && done.stats.ttft_ms !== undefined && done.stats.attempts === 1)
  })

test('server figures are kept apart from measured ones', async () => {
  const { stats } = await gateway.complete(ask('slow'))
  assert.deepEqual([stats.server_tokens_per_second, stats.server_prompt_per_second], [61.2, 900.5])
  assert.ok(stats.tokens_per_second! > 5 && stats.tokens_per_second! < 60 && stats.total_ms >= 200)
})

test('thinking, tools, json and whole answers', async () => {
  for (const model of ['thinks', 'reasons']) {
    const done = await gateway.complete(ask(model))
    assert.ok(done.reasoning.trim() === 'Считаю в уме' && done.text.startsWith('Это ответ'))
  }
  assert.deepEqual((await gateway.complete(ask('tools'))).tool_calls, [{ id: 'c1', name: 'list_tasks', arguments: { day: 'today' } }])
  assert.deepEqual((await gateway.complete(ask('json', { json_mode: true }))).json(), { ok: true })
  const whole = await gateway.complete(ask('whole'))
  assert.ok(whole.text.startsWith('Это') && whole.stats.tokens_per_second === undefined) // no span to measure
})

for (const [model, code] of Object.entries({
  nope: 'model-not-found', oom: 'out-of-memory', overflow: 'context-overflow', quota: 'no-credits', limited: 'rate-limited',
  empty: 'empty-response', 'mid-error': 'server', drop: 'interrupted', html: 'bad-address', redirect: 'bad-address', '': 'no-model',
}))
  test(`failure "${model}" is ${code}`, async () => assert.equal((await failure(ask(model))).code, code))

test('wrong key and no server', async () => {
  assert.equal((await failure(ask('ok', { key: 'wrong' }))).code, 'unauthorized')
  const error = await failure(ask('ok', { at: 'http://127.0.0.1:9999' }))
  assert.ok(error.code === 'unreachable' && error.never_sent && waits.length === 0)
})

test('a partial answer is delivered before the failure', async () => {
  let got = ''
  await assert.rejects(async () => {
    for await (const e of gateway.stream(ask('drop'))) if (e.kind === 'text') got += e.text
  }, (e: ai.AiError) => e.code === 'interrupted')
  assert.equal(got, 'Это ответ тестового ')
})

test('timeouts', async () => {
  assert.equal((await failure(ask('silent', { settings: { first_token_seconds: 0.3 } }))).code, 'timeout')
  assert.ok((await gateway.complete(ask('late', { settings: { first_token_seconds: 5 } }))).text) // slow to start is not a failure
  assert.equal((await failure(ask('late', { settings: { first_token_seconds: 0.2 } }))).code, 'timeout')
})

test('retries are few and wait as told', async () => {
  const done = await gateway.complete(ask('down-once'))
  assert.deepEqual([done.stats.attempts, waits, done.notices[0]!.kind], [2, [0.5], 'retry'])
  assert.equal((await gateway.complete(ask('limited-once'))).stats.attempts, 2)
  const count = async () => (await log()).log.length
  let start = await count()
  assert.equal((await failure(ask('down'))).code, 'server')
  assert.equal((await count()) - start, 3) // the first try and two more
  start = await count()
  await failure(ask('limited')) // told to wait an hour: not repeated
  assert.equal((await count()) - start, 1)
})

test('stop closes the connection and frees the queue', async () => {
  const stop = new AbortController()
  const running = failure(ask('very-slow', { signal: stop.signal }))
  const waiting = failure(ask('ok', { signal: stop.signal }))
  await settle()
  assert.deepEqual(Object.values(gateway.load()), [{ active: 1, waiting: 1 }])
  stop.abort()
  assert.deepEqual([(await running).code, (await waiting).code], ['cancelled', 'cancelled'])
  for await (const e of gateway.stream(ask('very-slow'))) if (e.kind === 'text') break // leaving the loop stops it too
  await settle()
  assert.deepEqual(Object.values(gateway.load()), [{ active: 0, waiting: 0 }])
  assert.equal((await log()).active, 0) // the server saw the connections close
  assert.ok((await gateway.complete(ask())).text)
})

test('a local model gets one request at a time, or as many as it says', async () => {
  const done = await Promise.all([1, 2, 3].map(() => gateway.complete(ask('slow'))))
  assert.ok(Math.max(...done.map(d => d.stats.queued_ms)) > 300)
  assert.equal((await log()).peak, 1)
  await Promise.all([1, 2].map(() => gateway.complete(ask('slow', { info: { id: 'slow', parallel: 2 } }))))
  assert.equal((await log()).peak, 2)
})

test('consent, key and secrets', async () => {
  const cloud = { ...ask('m'), connection: ai.connection({ kind: 'openrouter', model: 'm' }) }
  assert.equal((await failure({ ...cloud, consent: false })).code, 'consent')
  assert.equal((await failure({ ...cloud, key: null })).code, 'unauthorized')
  const done = await gateway.complete(ask('ok', { text: 'мой ключ sk-0123456789abcdef0123456789' }))
  assert.deepEqual(done.notices, [{ kind: 'secrets-removed', found: { token: 1 } }])
  assert.ok(!JSON.stringify((await log()).log.at(-1).body).includes('0123456789abcdef'))
})

test('own headers do not replace the key', async () => {
  await gateway.complete(ask('ok', { headers: { 'x-title': 'Editor', authorization: 'Bearer other' } }))
  const { headers } = (await log()).log.at(-1)
  assert.deepEqual([headers['x-title'], headers.authorization], ['Editor', 'Bearer k'])
})

test('the context is fitted, and said', async () => {
  const messages: ai.Message[] = []
  for (let i = 0; i < 30; i++) messages.push({ role: 'user', content: `вопрос ${i} ${'а'.repeat(600)}` }, { role: 'assistant', content: 'ответ' })
  messages.push({ role: 'user', content: 'последний' })
  const done = await gateway.complete(ask('ok', { messages, settings: { window: 4000 } }))
  const sent = (await log()).log.at(-1).body.messages
  const note = done.notices.find(n => n.kind === 'context-shortened')
  assert.ok(note && note.dropped === messages.length - sent.length && note.dropped > 0 && sent.at(-1).content === 'последний')
  assert.equal(messages.length, 61)
  assert.equal((await failure(ask('ok', { text: 'в'.repeat(50_000), settings: { window: 4000 } }))).code, 'context-overflow')
})

test('backup model', async () => {
  const backup = ask('ok', { kind: 'magnitude' })
  const off = { at: 'http://127.0.0.1:9999' }
  const done = await gateway.complete(ask('ok', { ...off, backup }))
  assert.ok(done.text && done.stats.fallback_from === 'lmstudio' && done.notices[0]!.kind === 'fallback')
  assert.equal((await failure(ask('drop', { backup }))).code, 'interrupted') // half an answer is not started again elsewhere
  const cloud = { ...ask('m'), connection: ai.connection({ kind: 'openrouter', model: 'm' }) }
  assert.equal((await failure(ask('ok', { ...off, backup: cloud }))).code, 'unreachable') // not to the internet without permission
})

test('user limits', async () => {
  const limits = { per_minute: 1 }
  assert.ok((await gateway.complete(ask('ok', { limits }))).text)
  assert.equal((await failure(ask('ok', { limits }))).code, 'limit-rate')
})

test('models and check', async () => {
  const at = (kind: string, base_url = server) => ai.connection({ kind, base_url })
  const lm = await gateway.check(at('lmstudio'))
  const ok = lm.models.find(m => m.id === 'ok')
  assert.deepEqual([lm.state, ai.windowOf(ok), ok?.parallel, ok?.loaded, ok?.tools], ['online', 8192, 2, true, true])
  const magnitude = await gateway.check(at('magnitude'))
  assert.deepEqual([magnitude.models[0]?.context_max, magnitude.models[0]?.images], [32768, false])
  const ollama = (await gateway.models(at('ollama'), null, { model: 'ok' })).find(m => m.id === 'ok')
  assert.deepEqual([ollama?.context_loaded, ollama?.context_max, ollama?.tools], [4096, 40960, true])
  assert.equal((await gateway.check(at('lmstudio'), 'wrong')).state, 'unauthorized')
  assert.equal((await gateway.check(at('lmstudio', 'http://127.0.0.1:9999'))).state, 'offline')
})
