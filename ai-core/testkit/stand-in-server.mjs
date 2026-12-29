// A stand-in for AI servers, for automatic tests only. It has no model: it answers with fixed
// words so that tests can check addresses, streaming, failures and limits. Every answer carries
// the header `x-ai-core-stand-in`, and kit/main.mjs refuses to report it as a real model.
//
//   node stand-in-server.mjs [port]      prints "listening <port>"
//
// What happens is chosen by the model name: "ok", "slow", "drop", ... (see `answer`).
import http from 'node:http'
import { act } from './actor.mjs'

const words = ['Это ', 'ответ ', 'тестового ', 'сервера, ', 'не ', 'модели.']
let log = []
let active = 0
let peak = 0
const once = new Map()

const names = ['ok', 'slow', 'very-slow', 'thinks', 'reasons', 'tools', 'json', 'drop', 'silent', 'late', 'whole', 'empty', 'mid-error', 'limited', 'limited-once', 'down-once', 'down', 'oom', 'overflow', 'quota', 'html', 'redirect', 'actor-good', 'actor-bad']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'x-ai-core-stand-in': '1', 'access-control-allow-origin': '*', ...headers })
  res.end(JSON.stringify(body))
}
const fail = (res, status, message, extra = {}, headers = {}) => json(res, status, { error: { message, ...extra } }, headers)

// One piece of an answer in the shape of each API.
const shapes = {
  openai: {
    text: t => ({ choices: [{ index: 0, delta: { content: t } }] }),
    thought: t => ({ choices: [{ index: 0, delta: { reasoning_content: t } }] }),
    end: (i, o) => [
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: i, completion_tokens: o }, timings: { prompt_per_second: 900.5, predicted_per_second: 61.2, cache_n: 0 } },
      '[DONE]',
    ],
  },
  anthropic: {
    text: t => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }),
    thought: t => ({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: t } }),
    end: (i, o) => [{ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: o } }, { type: 'message_stop' }],
  },
  gemini: {
    text: t => ({ candidates: [{ content: { parts: [{ text: t }] } }] }),
    thought: t => ({ candidates: [{ content: { parts: [{ text: t, thought: true }] } }] }),
    end: (i, o) => [{ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: i, candidatesTokenCount: o } }],
  },
}

async function answer(req, res, shape, model, body) {
  const s = shapes[shape]
  const count = JSON.stringify(body.messages ?? body.contents ?? '').length
  const input = Math.ceil(count / 4)
  const first = key => {
    const n = (once.get(key) ?? 0) + 1
    once.set(key, n)
    return n === 1
  }
  if (model === 'limited' || (model === 'limited-once' && first('limited'))) return fail(res, 429, 'Too many requests', {}, { 'retry-after': model === 'limited' ? '3600' : '0' })
  if (model === 'down' || (model === 'down-once' && first('down'))) return fail(res, 503, 'Service unavailable')
  if (model === 'oom') return fail(res, 500, 'Not enough memory to load the model', { code: 'memory_shortage' })
  if (model === 'overflow') return fail(res, 400, 'The prompt is longer than the context length of the model')
  if (model === 'quota') return fail(res, 429, 'You exceeded your current quota', { code: 'insufficient_quota' })
  if (model === 'redirect') return res.writeHead(302, { location: 'http://127.0.0.1:9/', 'x-ai-core-stand-in': '1' }).end()
  if (model === 'html') return res.writeHead(200, { 'content-type': 'text/html', 'x-ai-core-stand-in': '1' }).end('<h1>Router login</h1>')
  if (!names.includes(model)) return fail(res, 404, `model '${model}' not found`, { code: 'model_not_found' })
  if (model === 'silent') return // never answers
  if (model === 'late') await sleep(700)
  if (model === 'whole' || body.stream === false) {
    const text = model === 'json' ? '```json\n{"ok": true}\n```' : words.join('')
    return json(res, 200, { choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: input, completion_tokens: 6 } })
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'x-ai-core-stand-in': '1' })
  const send = part => res.write(`data: ${typeof part === 'string' ? part : JSON.stringify(part)}\n\n`)
  res.write(': keep-alive\n\n')
  if (shape === 'anthropic') send({ type: 'message_start', message: { usage: { input_tokens: input } } })
  if (model.startsWith('actor')) {
    const { text = '', tool, slow } = act(body, model === 'actor-good')
    if (tool) send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] } }] })
    for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) {
      if (res.destroyed) return
      send(s.text(piece))
      if (slow) await sleep(5)
    }
    for (const part of s.end(input, Math.ceil(text.length / 4) || 5)) send(part)
    return res.end()
  }
  if (model === 'thinks') for (const t of ['<thi', 'nk>Считаю', ' в уме</th', 'ink>']) send(s.text(t))
  if (model === 'reasons') send(s.thought('Считаю в уме'))
  if (model === 'tools') {
    send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_tasks', arguments: '{"day":' } }] } }] })
    send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"today"}' } }] } }] })
  } else if (model !== 'empty') {
    const parts = model === 'json' ? ['{"ok"', ': true}'] : model === 'very-slow' ? Array(200).fill('слово ') : words
    for (const [n, w] of parts.entries()) {
      if (res.destroyed) return
      if (model === 'drop' && n === 3) {
        await sleep(60) // let the first words leave before the line is cut
        return res.destroy()
      }
      if (model === 'mid-error' && n === 3) {
        send({ error: { code: 502, message: 'Provider disconnected' }, choices: [{ delta: {}, finish_reason: 'error' }] })
        return res.end()
      }
      send(s.text(w))
      if (model.includes('slow')) await sleep(40)
    }
  }
  for (const part of s.end(input, 6)) send(part)
  res.end()
}

const modelList = names.map(id => ({ id, object: 'model' }))

const server = http.createServer(async (req, res) => {
  let raw = ''
  for await (const part of req) raw += part
  const url = new URL(req.url, 'http://x')
  const path = url.pathname
  if (path === '/__log') return json(res, 200, { log, active, peak })
  if (path === '/__reset') {
    log = []
    peak = 0
    once.clear()
    return json(res, 200, {})
  }
  const body = raw ? JSON.parse(raw) : {}
  log.push({ method: req.method, path: req.url, headers: req.headers, body })
  const key = (req.headers.authorization ?? '').replace('Bearer ', '') || req.headers['x-api-key'] || req.headers['x-goog-api-key']
  if (key === 'wrong') return fail(res, 401, 'Invalid API key')

  if (path === '/api/v1/models')
    return json(res, 200, {
      models: names.map(id => ({
        type: 'llm', key: id, display_name: `Stand-in ${id}`, quantization: { name: 'none', bits_per_weight: null }, size_bytes: 1000,
        loaded_instances: id === 'ok' || id.startsWith('actor') ? [{ id, config: { context_length: 8192, parallel: 2 } }] : [], max_context_length: 262144,
        capabilities: { vision: false, trained_for_tool_use: true, reasoning: { allowed_options: ['off', 'on'], default: 'on' } },
      })),
    })
  if (path === '/api/ps') return json(res, 200, { models: [{ name: 'ok', model: 'ok', context_length: 4096 }] })
  if (path === '/api/show') return json(res, 200, { capabilities: ['completion', 'tools'], model_info: { 'qwen3moe.context_length': 40960 } })
  if (path === '/inference/v1/models')
    return json(res, 200, { data: names.map(id => ({ id, name: `Stand-in ${id}`, context_length: 32768, architecture: { input_modalities: ['text'] }, supported_parameters: ['tools', 'temperature'], reasoning: { supported_efforts: ['off', 'low', 'high'] } })) })
  if (path === '/v1beta/models') return json(res, 200, { models: names.map(id => ({ name: `models/${id}`, inputTokenLimit: 1000000, supportedGenerationMethods: ['generateContent'] })) })
  if (path.endsWith('/models')) return json(res, 200, { object: 'list', data: modelList })
  if (path.endsWith('/count_tokens')) return json(res, 200, { input_tokens: 42 })

  const gemini = /^\/v1beta\/models\/([^:]+):/.exec(path)
  const shape = gemini ? 'gemini' : path.endsWith('/messages') ? 'anthropic' : path.endsWith('/chat/completions') ? 'openai' : null
  if (!shape) return json(res, 200, { error: `Unexpected endpoint or method. (${req.method} ${path})` }) // as LM Studio does
  active += 1
  peak = Math.max(peak, active)
  res.on('close', () => (active -= 1))
  await answer(req, res, shape, gemini ? gemini[1] : body.model, body)
})

server.listen(Number(process.argv[2] ?? 0), '127.0.0.1', () => console.log(`listening ${server.address().port}`))
process.on('SIGTERM', () => process.exit(0))
