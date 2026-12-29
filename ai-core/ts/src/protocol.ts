/**
 * Requests and answers of the three APIs providers speak: OpenAI-style, Anthropic and Gemini.
 * Pure functions and one stream reader; nothing here touches the network.
 */
import { AiError, asObject, classifyKnown, errorOf } from './errors.ts'
import type { Connection, Dialect } from './registry.ts'
import { Unwrap, parseArguments } from './thinking.ts'
import type { Event, Message, ModelInfo, Params, Timings, ToolCall, ToolSpec, Usage } from './types.ts'

type Json = Record<string, unknown>

export interface HttpRequest {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  body?: Json
}

function headersFor(conn: Connection, key: string | null | undefined): Record<string, string> {
  const { dialect, version } = conn.spec
  const out: Record<string, string> = { accept: 'application/json' }
  if (dialect === 'anthropic' && version) out['anthropic-version'] = version
  if (key) {
    if (dialect === 'anthropic') out['x-api-key'] = key
    else if (dialect === 'gemini') out['x-goog-api-key'] = key
    else out['authorization'] = `Bearer ${key}`
  }
  return out
}

const IMAGE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/

const pictures = (m: Message): { mime: string; data: string }[] =>
  (m.images ?? []).map(url => {
    const match = IMAGE.exec(url)
    if (!match) throw new AiError('bad-request', 'images must be PNG, JPEG, WebP or GIF data, not links')
    return { mime: match[1]!, data: match[2]! }
  })

const AUDIO = /^data:audio\/([a-z0-9.+-]{1,20});base64,([A-Za-z0-9+/=]+)$/

const sounds = (m: Message): { format: string; data: string }[] =>
  (m.audio ?? []).map(url => {
    const match = AUDIO.exec(url)
    if (!match) throw new AiError('bad-request', 'sound must be data, not a link')
    return { format: match[1]!, data: match[2]! }
  })

/** The effort to send: as set, unless the server lists efforts for this model and it is not there. */
function effortFor(conn: Connection, params: Params, info: ModelInfo | undefined): string | null {
  const { effort } = params
  if (!effort || !conn.spec.effort) return null
  const listed = info?.efforts
  if (!listed) return conn.spec.effort === 'listed' ? null : effort
  if (listed.includes(effort)) return effort
  return effort === 'none' && listed.includes('off') ? 'off' : null
}

function sampling(conn: Connection, p: Params): Json {
  const values = p as Json
  return Object.fromEntries(
    conn.spec.sampling.map(n => [n, values[n]] as const).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length)),
  )
}

export interface ChatOptions {
  model?: string
  params?: Params
  tools?: readonly ToolSpec[]
  schema?: Json
  json_mode?: boolean
  stream?: boolean
  info?: ModelInfo
}

interface Built extends ChatOptions {
  model: string
  params: Params
  tools: readonly ToolSpec[]
  stream: boolean
}

export function buildChat(conn: Connection, key: string | null | undefined, messages: readonly Message[], options: ChatOptions = {}): HttpRequest {
  const model = options.model || conn.model
  if (!model) throw new AiError('no-model')
  const o: Built = { ...options, model, params: options.params ?? conn.params, tools: options.tools ?? [], stream: options.stream ?? true }
  // LM Studio takes only a schema. An open one asks for "some JSON object".
  if (!o.schema && o.json_mode && conn.kind === 'lmstudio') o.schema = { type: 'object' }
  const { url, body } = { openai, anthropic, gemini }[conn.spec.dialect](conn, messages, o)
  return { method: 'POST', url, headers: { ...headersFor(conn, key), 'content-type': 'application/json' }, body }
}

type Part = Pick<HttpRequest, 'url'> & { body: Json }

function openai(conn: Connection, messages: readonly Message[], o: Built): Part {
  const wire = (m: Message): Json => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content }
    const media = [
      ...pictures(m).map(i => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })),
      ...sounds(m).map(s => ({ type: 'input_audio', input_audio: { data: s.data, format: s.format } })),
    ]
    const content = media.length ? [{ type: 'text', text: m.content }, ...media] : m.content
    const calls = m.tool_calls?.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) }, ...c.opaque }))
    return { role: m.role, content, ...(calls?.length ? { tool_calls: calls } : {}) }
  }
  const { spec } = conn
  const body: Json = { model: o.model, messages: messages.map(wire), stream: o.stream, ...sampling(conn, o.params) }
  if (o.stream && spec.usage) body['stream_options'] = { include_usage: true }
  if (o.params.max_tokens) body[spec.maxTokens] = o.params.max_tokens
  const effort = effortFor(conn, o.params, o.info)
  if (effort) {
    if (spec.effort === 'reasoning') body['reasoning'] = { effort }
    else {
      if (spec.effort === 'enable_thinking') body['enable_thinking'] = effort !== 'none'
      if (spec.effort !== 'enable_thinking' || effort !== 'none') body['reasoning_effort'] = effort
    }
  }
  if (o.tools.length) body['tools'] = o.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
  if (o.schema && spec.json.includes('json_schema')) body['response_format'] = { type: 'json_schema', json_schema: { name: 'answer', schema: o.schema } }
  else if (o.schema || o.json_mode) body['response_format'] = { type: 'json_object' }
  return { url: `${conn.base_url}/chat/completions`, body }
}

const systemOf = (messages: readonly Message[]): string => messages.filter(m => m.role === 'system' && m.content).map(m => m.content).join('\n\n')

/** Neighbouring entries of one role become one: results of parallel calls belong in one turn. */
function collect<K extends string>(field: K): { out: Json[]; add: (role: string, items: Json[]) => void } {
  const out: Json[] = []
  return {
    out,
    add(role, items) {
      const last = out.at(-1)
      if (last?.['role'] === role) (last[field] as Json[]).push(...items)
      else if (items.length) out.push({ role, [field]: items })
    },
  }
}

function anthropicMessages(messages: readonly Message[]): Json[] {
  const { out, add } = collect('content')
  for (const m of messages) {
    if (m.audio?.length) throw new AiError('bad-request', 'this service takes no sound')
    const text = m.content ? [{ type: 'text', text: m.content }] : []
    if (m.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }])
    else if (m.role === 'assistant') add('assistant', [...text, ...(m.tool_calls ?? []).map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments }))])
    else if (m.role === 'user') add('user', [...pictures(m).map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })), ...text])
  }
  return out
}

function anthropic(conn: Connection, messages: readonly Message[], o: Built): Part {
  const system = systemOf(messages)
  const effort = effortFor(conn, o.params, o.info)
  const output: Json = {
    ...(effort && effort !== 'none' && effort !== 'minimal' ? { effort } : {}),
    ...(o.schema ? { format: { type: 'json_schema', schema: o.schema } } : {}),
  }
  const body: Json = {
    model: o.model,
    max_tokens: o.params.max_tokens || 4096,
    stream: o.stream,
    messages: anthropicMessages(messages),
    ...(system ? { system } : {}),
    ...(o.params.stop?.length ? { stop_sequences: o.params.stop } : {}),
    ...(o.tools.length ? { tools: o.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
    ...(Object.keys(output).length ? { output_config: output } : {}),
  }
  return { url: `${conn.base_url}/v1/messages`, body }
}

const GEMINI_NAMES: Record<string, string> = { temperature: 'temperature', top_p: 'topP', stop: 'stopSequences', seed: 'seed' }

function gemini(conn: Connection, messages: readonly Message[], o: Built): Part {
  const { out, add } = collect('parts')
  const names = new Map(messages.flatMap(m => (m.tool_calls ?? []).map(c => [c.id, c.name] as const)))
  for (const m of messages) {
    const text = m.content ? [{ text: m.content }] : []
    if (m.role === 'tool') add('user', [{ functionResponse: { name: names.get(m.tool_call_id ?? '') ?? m.name ?? 'tool', response: { result: m.content } } }])
    else if (m.role === 'assistant') add('model', [...text, ...(m.tool_calls ?? []).map(c => ({ functionCall: { name: c.name, args: c.arguments }, ...c.opaque }))])
    else if (m.role === 'user') add('user', [...[...pictures(m), ...sounds(m).map(s => ({ mime: `audio/${s.format}`, data: s.data }))].map(i => ({ inlineData: { mimeType: i.mime, data: i.data } })), ...text])
  }
  const config: Json = Object.fromEntries(Object.entries(sampling(conn, o.params)).map(([k, v]) => [GEMINI_NAMES[k] ?? k, v]))
  if (o.params.max_tokens) config['maxOutputTokens'] = o.params.max_tokens
  if (o.schema || o.json_mode) config['responseMimeType'] = 'application/json'
  if (o.schema) config['responseJsonSchema'] = o.schema
  const system = systemOf(messages)
  const body: Json = {
    contents: out,
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(Object.keys(config).length ? { generationConfig: config } : {}),
    ...(o.tools.length ? { tools: [{ functionDeclarations: o.tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] } : {}),
  }
  const action = o.stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
  return { url: `${conn.base_url}/v1beta/models/${o.model.replace(/^models\//, '')}:${action}`, body }
}

// ---------- models ----------
const LISTS: Record<Dialect, string> = { openai: '/models', anthropic: '/v1/models?limit=1000', gemini: '/v1beta/models?pageSize=1000' }

export const buildModels = (conn: Connection, key?: string | null): HttpRequest => ({ method: 'GET', url: conn.base_url + LISTS[conn.spec.dialect], headers: headersFor(conn, key) })

/** The server's address without the API's path, where LM Studio and Ollama keep their own API. */
export const serverRoot = ({ base_url, spec }: Connection): string => (spec.root && base_url.endsWith(spec.root) ? base_url.slice(0, -spec.root.length) : base_url)

/** Extra requests that say more about models than the common list does. All of them are optional. */
export function buildDetails(conn: Connection, key?: string | null, model = ''): HttpRequest[] {
  const root = serverRoot(conn)
  const headers = headersFor(conn, key)
  const get = (path: string): HttpRequest => ({ method: 'GET', url: root + path, headers })
  if (conn.spec.details === 'lmstudio') return [get('/api/v1/models'), get('/api/v0/models')]
  if (conn.spec.details === 'ollama') {
    const show: HttpRequest = { method: 'POST', url: `${root}/api/show`, headers: { ...headers, 'content-type': 'application/json' }, body: { model } }
    return [get('/api/ps'), ...(model ? [show] : [])]
  }
  return []
}

/** A request that has the server count the tokens exactly, where it has such a thing. */
export function buildCount(conn: Connection, key: string | null | undefined, model: string, messages: readonly Message[]): HttpRequest | null {
  if (conn.spec.count !== 'anthropic') return null
  const base = conn.kind === 'magnitude' ? `${serverRoot(conn)}/inference/anthropic` : conn.base_url
  const system = systemOf(messages)
  return {
    method: 'POST',
    url: `${base}/v1/messages/count_tokens`,
    headers: { 'anthropic-version': '2023-06-01', ...headersFor(conn, key), 'content-type': 'application/json' },
    body: { model, messages: anthropicMessages(messages), ...(system ? { system } : {}) },
  }
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : undefined)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter(x => typeof x === 'string').map(x => x.slice(0, 60)) : undefined)
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asObject) : [])

/** Prices come as strings, in dollars per token. */
function price(v: unknown): number | undefined {
  const perToken = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN
  return perToken >= 0 ? Math.round(perToken * 1e12) / 1e6 : undefined
}

/** Leaves out what is not known, so "not known" looks the same everywhere. */
function known<T extends object>(value: T): T {
  for (const key of Object.keys(value)) if ((value as Json)[key] === undefined) delete (value as Json)[key]
  return value
}

/** The model list. Throws bad-address when the answer is not a model list at all. */
export function parseModels(conn: Connection, data: unknown): ModelInfo[] {
  const { dialect } = conn.spec
  const items = asObject(data)[dialect === 'gemini' ? 'models' : 'data']
  if (!Array.isArray(items)) throw new AiError('bad-address', errorOf(data)?.[1] ?? 'the server answered, but not with a model list')
  return list(items).flatMap(item => {
    const id = text(item[dialect === 'gemini' ? 'name' : 'id'])
    if (!id || id.length > 300) return []
    return [known({ gemini: geminiModel, anthropic: anthropicModel, openai: openaiModel }[dialect](id, item))]
  })
}

function geminiModel(id: string, item: Json): ModelInfo {
  const methods = strings(item['supportedGenerationMethods'])
  return {
    id: id.replace(/^models\//, ''), name: text(item['displayName']), context_max: num(item['inputTokenLimit']), max_output: num(item['outputTokenLimit']),
    text: methods?.includes('generateContent'), embeddings: methods?.includes('embedContent'),
  }
}

function anthropicModel(id: string, item: Json): ModelInfo {
  const caps = asObject(item['capabilities'])
  const can = (name: string, of: Json = caps) => bool(asObject(of[name])['supported'])
  const effort = asObject(caps['effort'])
  return {
    id, name: text(item['display_name']), context_max: num(item['max_input_tokens']), max_output: num(item['max_tokens']),
    efforts: Object.keys(effort).length ? ['low', 'medium', 'high', 'xhigh', 'max'].filter(e => can(e, effort)) : undefined,
    images: can('image_input'), documents: can('pdf_input'), structured: can('structured_outputs'), text: true,
  }
}

function openaiModel(id: string, item: Json): ModelInfo {
  const top = asObject(item['top_provider'])
  const inputs = strings(asObject(item['architecture'])['input_modalities'])
  const params = strings(item['supported_parameters'])
  const pricing = asObject(item['pricing'])
  const name = text(item['name'])
  return {
    id, name: name === id ? undefined : name,
    context_max: num(item['context_length']) ?? num(top['context_length']), max_output: num(top['max_completion_tokens']),
    efforts: strings(asObject(item['reasoning'])['supported_efforts']),
    images: inputs?.includes('image'), audio: inputs?.includes('audio'), documents: inputs?.includes('file'), tools: params?.includes('tools'),
    structured: params?.some(p => p === 'structured_outputs' || p === 'response_format'),
    text: strings(asObject(item['architecture'])['output_modalities'])?.includes('text'),
    price_in: price(pricing['prompt']), price_out: price(pricing['completion']),
  }
}

/** Adds what LM Studio's and Ollama's own APIs say. Ids stay the ones the chat API accepts. */
export function applyDetails(models: readonly ModelInfo[], url: string, data: unknown): ModelInfo[] {
  const body = asObject(data)
  if (url.endsWith('/api/v1/models')) {
    const found = new Map<string, Json>()
    for (const item of list(body['models'])) for (const id of [item['key'], item['selected_variant'], ...list(item['loaded_instances']).map(i => i['id'])]) if (typeof id === 'string') found.set(id, item)
    return models.map(m => {
      const item = found.get(m.id)
      if (!item) return m
      const loaded = list(item['loaded_instances'])
      const config = asObject((loaded.find(i => i['id'] === m.id) ?? loaded[0])?.['config'])
      const caps = asObject(item['capabilities'])
      return known({
        ...m, name: text(item['display_name']) ?? m.name, loaded: loaded.length > 0, context_max: num(item['max_context_length']), context_loaded: num(config['context_length']),
        parallel: num(config['parallel']), quantization: text(asObject(item['quantization'])['name']), size_bytes: num(item['size_bytes']),
        embeddings: item['type'] === 'embedding', text: item['type'] === 'llm', images: bool(caps['vision']) ?? m.images, tools: bool(caps['trained_for_tool_use']) ?? m.tools,
        efforts: strings(asObject(caps['reasoning'])['allowed_options']) ?? m.efforts,
      })
    })
  }
  if (url.endsWith('/api/v0/models')) {
    const found = new Map(list(body['data']).map(i => [i['id'], i] as const))
    return models.map(m => {
      const item = found.get(m.id)
      if (!item || m.loaded !== undefined) return m // the v1 answer is richer and wins
      const kind = item['type']
      return known({
        ...m, loaded: item['state'] === 'loaded', context_max: num(item['max_context_length']), context_loaded: num(item['loaded_context_length']), quantization: text(item['quantization']),
        embeddings: kind === 'embeddings', text: kind === 'llm' || kind === 'vlm', images: kind === 'vlm' ? true : kind === 'llm' ? false : undefined,
      })
    })
  }
  if (url.endsWith('/api/ps')) {
    const running = new Map(list(body['models']).map(i => [i['model'] ?? i['name'], i] as const))
    return models.map(m => known({ ...m, loaded: running.has(m.id), context_loaded: num(running.get(m.id)?.['context_length']) }))
  }
  return [...models]
}

/** Ollama's /api/show for one model. */
export function applyShow(model: ModelInfo, data: unknown): ModelInfo {
  const body = asObject(data)
  const caps = strings(body['capabilities'])
  const context = Object.entries(asObject(body['model_info'])).find(([k]) => k.endsWith('.context_length'))?.[1]
  return known({
    ...model,
    ...(caps ? { text: caps.includes('completion'), images: caps.includes('vision'), tools: caps.includes('tools'), embeddings: caps.includes('embedding') } : {}),
    context_max: num(context) ?? model.context_max,
    efforts: strings(asObject(body['thinking'])['values']) ?? model.efforts,
  })
}

// ---------- answers ----------
/** All tokens read. Anthropic counts those that went through its cache separately. */
const anthropicInput = (usage: Json): number =>
  ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((sum, name) => sum + (num(usage[name]) ?? 0), 0)

interface Slot {
  id: string
  name: string
  arguments: string | Json
  opaque?: Json
}

/** The connection ended before the answer did. `events` holds what was still in the buffer. */
export class Interrupted extends AiError {
  readonly events: Event[]
  constructor(events: Event[]) {
    super('interrupted')
    this.events = events
  }
}

/** Feeds on the text of an answer and gives events. Works for streamed and whole answers. */
export class StreamReader {
  private readonly dialect: Dialect
  private buffer = ''
  private lines: string[] = []
  private readonly calls = new Map<number, Slot>()
  private readonly unwrap = new Unwrap()
  private usage: Usage = {}
  /** The server said the answer is complete. */
  finished = false
  finish_reason: string | null = null

  constructor(dialect: Dialect) {
    this.dialect = dialect
  }

  /** Gives events one by one, so text that came before a failure in the same piece is not lost. */
  *feed(chunk: string): Generator<Event> {
    const lines = (this.buffer + chunk).split('\n')
    this.buffer = lines.pop()!
    for (const line of lines) yield* this.line(line.replace(/\r$/, ''))
  }

  private line(line: string): Event[] {
    if (line.startsWith('data:')) {
      this.lines.push(line.slice(5).replace(/^ /, ''))
      return []
    }
    if (line || !this.lines.length) return [] // comments, event names, keep-alives
    const data = this.lines.join('\n')
    this.lines = []
    if (data.trim() === '[DONE]') {
      this.finished = true
      return []
    }
    let chunk: unknown
    try {
      chunk = JSON.parse(data)
    } catch {
      return []
    }
    return this.chunk(asObject(chunk))
  }

  chunk(chunk: Json): Event[] {
    const failed = chunk['error'] ? errorOf(chunk) : null
    if (failed) throw new AiError(classifyKnown(failed[0], failed[1], asObject(chunk['error'])['code'], 'server'), failed[1])
    return this[this.dialect](chunk)
  }

  /** The connection closed. Throws `Interrupted` when the server had not finished. */
  end(): Event[] {
    const events = this.buffer ? this.line(this.buffer.replace(/\r$/, '')) : []
    this.buffer = ''
    events.push(...this.line(''))
    const rest = this.unwrap.finish()
    if (rest) events.push({ kind: 'text', text: rest })
    if (!this.finished && this.finish_reason === null) throw new Interrupted(events)
    if (Object.keys(this.usage).length) events.push({ kind: 'usage', data: this.usage })
    const native = [...this.calls].sort(([a], [b]) => a - b).filter(([, s]) => s.name)
      .map(([i, s]): ToolCall => ({ id: s.id || `call_${i}`, name: s.name, arguments: parseArguments(s.arguments), ...(s.opaque ? { opaque: s.opaque } : {}) }))
    const calls = native.length ? native : this.unwrap.calls.length ? this.unwrap.calls : this.unwrap.thoughtCalls
    if (calls.length) events.push({ kind: 'tool_calls', tool_calls: calls })
    events.push({ kind: 'finish', data: { reason: this.finish_reason ?? 'stop' } })
    return events
  }

  private use(counts: Record<keyof Usage, unknown> | Partial<Record<keyof Usage, unknown>>): void {
    for (const [k, v] of Object.entries(counts)) if (typeof v === 'number') this.usage[k as keyof Usage] = Math.trunc(v)
  }

  private openai(chunk: Json): Event[] {
    const events: Event[] = []
    const usage = asObject(chunk['usage'])
    this.use({
      input: usage['prompt_tokens'], output: usage['completion_tokens'],
      cached: asObject(usage['prompt_tokens_details'])['cached_tokens'], reasoning: asObject(usage['completion_tokens_details'])['reasoning_tokens'],
    })
    if (chunk['timings']) {
      // llama.cpp style: Magnitude, llama.cpp server
      const t = asObject(chunk['timings'])
      const data: Timings = {}
      for (const [to, from] of [['prompt_per_second', 'prompt_per_second'], ['tokens_per_second', 'predicted_per_second'], ['cached', 'cache_n']] as const) {
        const v = t[from]
        if (typeof v === 'number') data[to] = v
      }
      events.push({ kind: 'timings', data })
    }
    for (const choice of list(chunk['choices'])) {
      const delta = asObject(choice['delta'])
      const part = Object.keys(delta).length ? delta : asObject(choice['message'])
      const thought = text(part['reasoning_content']) ?? text(part['reasoning'])
      if (thought) events.push({ kind: 'reasoning', text: thought })
      const content = text(part['content'])
      if (content) {
        const got = this.unwrap.feed(content)
        if (got.thought) events.push({ kind: 'reasoning', text: got.thought })
        if (got.text) events.push({ kind: 'text', text: got.text })
      }
      list(part['tool_calls']).forEach((piece, n) => {
        const index = typeof piece['index'] === 'number' ? piece['index'] : n
        const slot = this.calls.get(index) ?? { id: '', name: '', arguments: '' }
        this.calls.set(index, slot)
        const fn = asObject(piece['function'])
        slot.id = text(piece['id']) ?? slot.id
        slot.name = text(fn['name']) ?? slot.name
        const args = fn['arguments']
        if (args !== null && typeof args === 'object') slot.arguments = args as Json
        else if (typeof args === 'string') slot.arguments = (typeof slot.arguments === 'string' ? slot.arguments : '') + args
        if (piece['extra_content']) slot.opaque = { extra_content: piece['extra_content'] }
      })
      const reason = text(choice['finish_reason'])
      if (reason === 'error') throw new AiError('server', 'the provider failed while answering')
      this.finish_reason = reason ?? this.finish_reason
    }
    return events
  }

  private anthropic(chunk: Json): Event[] {
    const events: Event[] = []
    const index = typeof chunk['index'] === 'number' ? chunk['index'] : 0
    switch (chunk['type']) {
      case 'message': {
        // a whole answer
        list(chunk['content']).forEach((block, n) => events.push(...this.anthropic({ type: 'content_block_start', index: n, content_block: block })))
        const usage = asObject(chunk['usage'])
        this.use({ input: anthropicInput(usage), output: usage['output_tokens'], cached: usage['cache_read_input_tokens'] })
        this.finish_reason = text(chunk['stop_reason']) ?? null
        this.finished = true
        break
      }
      case 'message_start': {
        const usage = asObject(asObject(chunk['message'])['usage'])
        this.use({ input: anthropicInput(usage), cached: usage['cache_read_input_tokens'] })
        break
      }
      case 'content_block_start': {
        const block = asObject(chunk['content_block'])
        const input = asObject(block['input'])
        if (block['type'] === 'tool_use') this.calls.set(index, { id: text(block['id']) ?? '', name: text(block['name']) ?? '', arguments: Object.keys(input).length ? input : '' })
        else if (block['type'] === 'text' && text(block['text'])) events.push({ kind: 'text', text: text(block['text'])! })
        else if (block['type'] === 'thinking' && text(block['thinking'])) events.push({ kind: 'reasoning', text: text(block['thinking'])! })
        break
      }
      case 'content_block_delta': {
        const delta = asObject(chunk['delta'])
        const slot = this.calls.get(index)
        const [said, thought, json] = [text(delta['text']), text(delta['thinking']), text(delta['partial_json'])]
        if (said) events.push({ kind: 'text', text: said })
        else if (thought) events.push({ kind: 'reasoning', text: thought })
        else if (json && slot) slot.arguments = (typeof slot.arguments === 'string' ? slot.arguments : '') + json
        break
      }
      case 'message_delta':
        this.use({ output: asObject(chunk['usage'])['output_tokens'] })
        this.finish_reason = text(asObject(chunk['delta'])['stop_reason']) ?? this.finish_reason
        break
      case 'message_stop':
        this.finished = true
        break
    }
    return events
  }

  private gemini(chunk: Json): Event[] {
    const events: Event[] = []
    const candidate = list(chunk['candidates'])[0] ?? {}
    for (const part of list(asObject(candidate['content'])['parts'])) {
      if (part['functionCall']) {
        const call = asObject(part['functionCall'])
        const n = this.calls.size
        this.calls.set(n, {
          id: text(call['id']) ?? `call_${n}`, name: text(call['name']) ?? '', arguments: asObject(call['args']),
          ...(part['thoughtSignature'] ? { opaque: { thoughtSignature: part['thoughtSignature'] } } : {}),
        })
      } else if (text(part['text'])) events.push({ kind: part['thought'] ? 'reasoning' : 'text', text: text(part['text'])! })
    }
    const usage = asObject(chunk['usageMetadata'])
    this.use({ input: usage['promptTokenCount'], output: usage['candidatesTokenCount'], cached: usage['cachedContentTokenCount'], reasoning: usage['thoughtsTokenCount'] })
    const blocked = asObject(chunk['promptFeedback'])['blockReason']
    if (blocked) throw new AiError('bad-request', `the provider blocked the request: ${String(blocked)}`)
    const reason = text(candidate['finishReason'])
    if (reason && reason !== 'FINISH_REASON_UNSPECIFIED') this.finish_reason = reason.toLowerCase()
    return events
  }
}

/** The JSON object of an answer, also when the model wrapped it in a fence or in words. */
export function parseJsonAnswer(answer: string): Json {
  const said = answer.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/.exec(said)?.[1]
  const [start, end] = [said.indexOf('{'), said.lastIndexOf('}')]
  for (const candidate of [said, fence, start >= 0 && start < end ? said.slice(start, end + 1) : undefined]) {
    if (!candidate) continue
    try {
      const value: unknown = JSON.parse(candidate)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Json
    } catch {
      continue
    }
  }
  throw new AiError('bad-json', said.slice(0, 120))
}
