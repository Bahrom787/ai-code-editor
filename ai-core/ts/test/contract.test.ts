/** The shared cases of the contract. The Python version runs the same files. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as ai from '../src/index.ts'
import * as data from '../src/contract.ts'
import { Interrupted, applyDetails, applyShow } from '../src/protocol.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cases = (name: string): any => JSON.parse(readFileSync(new URL(`../../contract/cases/${name}.json`, import.meta.url), 'utf8'))
const codeOf = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    if (error instanceof ai.AiError) return error.code
    throw error
  }
  return 'no error'
}

test('the generated contract is the contract', () => {
  for (const name of ['providers', 'messages', 'classify', 'secrets', 'routing'] as const)
    assert.deepEqual(data[name], JSON.parse(readFileSync(new URL(`../../contract/${name}.json`, import.meta.url), 'utf8')))
})

for (const c of cases('errors'))
  test(`error: ${c.name}`, () => {
    const error = ai.classifyHttp(c.status, c.body, c.headers)
    assert.equal(error.code, c.code)
    if ('retry_after' in c) assert.equal(error.retry_after ?? null, c.retry_after)
  })

for (const c of cases('streams'))
  for (const size of [1, 7, 10_000])
    test(`stream: ${c.name}, pieces of ${size}`, () => {
      const reader = new ai.StreamReader(c.dialect)
      const events: ai.Event[] = []
      let error: string | undefined
      try {
        for (let i = 0; i < c.input.length; i += size) for (const e of reader.feed(c.input.slice(i, i + size))) events.push(e)
        events.push(...reader.end())
      } catch (e) {
        if (!(e instanceof ai.AiError)) throw e
        error = e.code
        if (e instanceof Interrupted) events.push(...e.events)
      }
      const joined = (kind: 'text' | 'reasoning') => events.map(e => (e.kind === kind ? e.text : '')).join('')
      const last = (kind: string) => (events.findLast(e => e.kind === kind) as { data?: unknown } | undefined)?.data
      assert.equal(error, c.error)
      assert.equal(joined('text'), c.text)
      assert.equal(joined('reasoning'), c.reasoning ?? '')
      if (error) return
      assert.deepEqual(last('finish'), { reason: c.finish })
      assert.deepEqual(last('usage') ?? {}, c.usage ?? {})
      assert.deepEqual(last('timings') ?? {}, c.timings ?? {})
      assert.deepEqual(events.flatMap(e => (e.kind === 'tool_calls' ? e.tool_calls : [])), c.tools ?? [])
    })

for (const c of cases('requests'))
  test(`request: ${c.name}`, () => {
    const messages = c.messages.map((m: object) => ({ content: '', ...m }))
    const build = () =>
      ai.buildChat(ai.connection(c.connection), c.key, messages, {
        params: c.params, tools: c.tools, schema: c.schema, json_mode: c.json_mode, stream: c.stream, info: c.info ? { id: 'm', ...c.info } : undefined,
      })
    if (c.error) return assert.equal(codeOf(build), c.error)
    const request = build()
    assert.equal(request.url, c.url)
    assert.deepEqual(request.headers, c.headers)
    assert.deepEqual(JSON.parse(JSON.stringify(request.body)), c.body)
  })

for (const c of cases('models'))
  test(`models: ${c.name}`, () => {
    let models = ai.parseModels(ai.connection(c.connection), c.list)
    for (const [url, found] of Object.entries(c.details ?? {})) models = applyDetails(models, url, found)
    for (const [id, found] of Object.entries(c.show ?? {})) models = models.map(m => (m.id === id ? applyShow(m, found) : m))
    assert.deepEqual(models, c.models)
  })

test('addresses', () => {
  const { base, refused, network } = cases('addresses')
  for (const [kind, raw, expected] of base) assert.equal(ai.connection({ kind, base_url: raw }).base_url, expected)
  for (const [kind, raw] of refused) assert.equal(codeOf(() => ai.connection({ kind, base_url: raw })), 'bad-address', raw)
  for (const [url, expected] of network) assert.equal(ai.networkOfUrl(url), expected, url)
})

test('secrets', () => {
  const { cases: list, files } = cases('secrets')
  for (const c of list) {
    const { text, found } = ai.redact(c.in, { code: c.code, known_only: c.known_only })
    assert.deepEqual([text.replaceAll(ai.MARKER, '[X]'), found], [c.out, c.found], c.in)
  }
  for (const path of files.secret) assert.ok(ai.isSecretFile(path), path)
  for (const path of files.open) assert.ok(!ai.isSecretFile(path), path)
})

test('routing words', () => {
  for (const [text, category] of cases('routing').classify) assert.equal(ai.classify(text).category, category, text)
})

test('messages in three languages', () => {
  for (const code of Object.keys(data.messages) as ai.ErrorCode[])
    for (const language of ['ru', 'en', 'uz'] as const) assert.match(ai.message(code, language, { name: 'LM Studio', model: 'qwen' }), /^[^{]+$/)
})

test('an answer as JSON', () => {
  assert.deepEqual(ai.parseJsonAnswer('```json\n{"a": 1}\n```'), { a: 1 })
  assert.deepEqual(ai.parseJsonAnswer('Вот: {"a": {"b": 2}} готово'), { a: { b: 2 } })
  for (const bad of ['нет', '[1]', '{"a": ']) assert.equal(codeOf(() => ai.parseJsonAnswer(bad)), 'bad-json')
})
