/**
 * The data every part of ai-core works with. Field names are the same in the Python version and in
 * exported settings, so one contract describes both.
 */
export type Role = 'system' | 'user' | 'assistant' | 'tool'

export interface ToolSpec {
  name: string
  description: string
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  /** What the provider wants back unchanged with this call (Gemini's thought signature). */
  opaque?: Record<string, unknown>
}

export interface Message {
  role: Role
  content: string
  /** data:image/...;base64,... only, never links. */
  images?: string[]
  /** data:audio/<format>;base64,... */
  audio?: string[]
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
  /** Never dropped when the conversation is shortened (a page, a chosen document). */
  pinned?: boolean
  /** Material that may be cut from the end when nothing else is left to shorten. */
  shrinkable?: boolean
}

/** Only values that are set are sent; what a provider does not accept is left out. */
export interface Params {
  temperature?: number
  top_p?: number
  top_k?: number
  presence_penalty?: number
  repeat_penalty?: number
  max_tokens?: number
  stop?: string[]
  seed?: number
  /** none, minimal, low, medium, high, xhigh, max */
  effort?: string
}

/** What the server says about a model. A missing field means "not known": nothing is guessed. */
export interface ModelInfo {
  id: string
  name?: string
  loaded?: boolean
  context_max?: number
  context_loaded?: number
  max_output?: number
  quantization?: string
  size_bytes?: number
  parallel?: number
  efforts?: string[]
  images?: boolean
  audio?: boolean
  documents?: boolean
  tools?: boolean
  structured?: boolean
  embeddings?: boolean
  text?: boolean
  /** US dollars per million tokens. */
  price_in?: number
  price_out?: number
}

/**
 * The context that applies now. A model that is not loaded yet will be loaded with the server's own
 * setting, usually far below the maximum, so then it is not known.
 */
export const windowOf = (info: ModelInfo | undefined): number | undefined => info?.context_loaded ?? (info?.loaded === false ? undefined : info?.context_max)

export interface Stats {
  model: string
  provider: string
  queued_ms: number
  /** From sending the request to the first token, thinking included. */
  ttft_ms?: number
  total_ms: number
  input_tokens?: number
  output_tokens?: number
  cached_tokens?: number
  /** true: the server counted the tokens; false: they are estimated here. */
  tokens_counted: boolean
  /** Measured here, from the first token to the last. */
  tokens_per_second?: number
  /** As the server reports it. */
  server_tokens_per_second?: number
  server_prompt_per_second?: number
  context_window?: number
  /** Share of the window, 0..1. */
  context_used?: number
  finish?: string
  attempts: number
  fallback_from?: string
}

export type Usage = Partial<Record<'input' | 'output' | 'cached' | 'reasoning', number>>
export type Timings = Partial<Record<'prompt_per_second' | 'tokens_per_second' | 'cached', number>>

export type Notice =
  | { kind: 'secrets-removed'; found: Record<string, number> }
  | { kind: 'context-shortened'; dropped: number; shortened: number; tokens: number; accuracy: string; window: number | undefined }
  | { kind: 'retry'; because: string; seconds: number }
  | { kind: 'fallback'; from: string; to: string; because: string }

export type Event =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool_calls'; tool_calls: ToolCall[] }
  | { kind: 'usage'; data: Usage }
  | { kind: 'timings'; data: Timings }
  | { kind: 'finish'; data: { reason: string } }
  | { kind: 'notice'; data: Notice }
  | { kind: 'done'; stats: Stats }
