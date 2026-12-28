/** The providers of the contract, connections to them, and settings without secrets. */
import { providers as DATA } from './contract.ts'
import { AiError } from './errors.ts'
import { networkOfUrl, type Network } from './network.ts'
import type { Params } from './types.ts'

export type Kind = keyof typeof DATA.providers
export type Dialect = 'openai' | 'anthropic' | 'gemini'

export interface ProviderSpec {
  name: string
  dialect: Dialect
  base: string
  root: string
  version?: string
  key: 'optional' | 'required'
  place: 'local' | 'cloud' | 'address'
  paid: boolean
  maxTokens: string
  usage: boolean
  sampling: readonly string[]
  effort: string | null
  json: readonly string[]
  details: string
  count: string | null
  docs: string
}

export const PROVIDERS: Record<Kind, ProviderSpec> = DATA.providers
export const VERSION = DATA.contract
export const KINDS = Object.keys(PROVIDERS) as Kind[]

/** Names the applications used before map to the contract's: "custom" is an OpenAI-compatible server. */
export function canonicalKind(kind: string): Kind {
  const name = (DATA.aliases as Record<string, string>)[kind] ?? kind
  if (!Object.hasOwn(PROVIDERS, name)) throw new AiError('bad-address', `unknown provider: ${kind}`)
  return name as Kind
}

export interface ConnectionSettings {
  kind: string
  base_url?: string
  model?: string
  id?: string
  name?: string
  params?: Params
  connect_seconds?: number
  /** Default: 300 s for local servers (a model may load), 120 s for others. */
  first_token_seconds?: number
  idle_seconds?: number
  /** Set by the user when the server does not say how long the model's context is. */
  window?: number
}

export interface Connection {
  readonly kind: Kind
  readonly base_url: string
  readonly model: string
  readonly id: string
  readonly name: string
  readonly params: Params
  readonly connect_seconds: number
  readonly first_token_seconds: number
  readonly idle_seconds: number
  readonly window: number | undefined
  readonly network: Network
  readonly spec: ProviderSpec
  readonly paid: boolean
}

export function connection(s: ConnectionSettings): Connection {
  const kind = canonicalKind(s.kind)
  const spec = PROVIDERS[kind]
  const base_url = apiBase(kind, s.base_url || spec.base)
  const network = networkOfUrl(base_url)
  return {
    kind, spec, base_url, network,
    model: s.model ?? '',
    id: s.id || kind,
    name: s.name || spec.name,
    params: s.params ?? {},
    connect_seconds: s.connect_seconds ?? 10,
    first_token_seconds: s.first_token_seconds ?? (network === 'internet' ? 120 : 300),
    idle_seconds: s.idle_seconds ?? 120,
    window: s.window,
    paid: spec.paid && network === 'internet',
  }
}

/**
 * The address the API lives at. An address typed without a path gets the provider's usual one; a
 * path that was typed is kept, so addresses saved by the applications go on working.
 */
export function apiBase(kind: Kind, raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new AiError('bad-address', 'not a valid address')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) throw new AiError('bad-address', 'the address must start with http:// or https://')
  if (url.username || url.password) throw new AiError('bad-address', 'put the key in the key field, not in the address')
  if (url.protocol === 'http:' && networkOfUrl(url.href) === 'internet') throw new AiError('bad-address', 'servers on the internet need https://')
  const { dialect, root } = PROVIDERS[kind]
  let path = url.pathname.replace(/\/+$/, '')
  if (dialect === 'gemini') path = path.replace(/\/openai$/, '').replace(/\/v1beta$/, '')
  else if (dialect === 'anthropic') path = path.replace(/\/v1$/, '')
  else if (!path) path = root
  return url.origin + path
}

const EXPORTED = ['id', 'kind', 'name', 'base_url', 'model', 'connect_seconds', 'first_token_seconds', 'idle_seconds', 'window'] as const
const PARAMS = ['temperature', 'top_p', 'top_k', 'presence_penalty', 'repeat_penalty', 'max_tokens', 'stop', 'seed', 'effort'] as const

const pick = (from: object, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(names.map(n => [n, (from as Record<string, unknown>)[n]] as const).filter(([, v]) => v !== undefined && v !== null))

/**
 * Settings to carry to another application or computer. Built from a list of allowed fields, so a
 * key can never be among them; the reader is told which connections need one.
 */
export function exportSettings(connections: readonly Connection[], routing: object = {}, limits: object = {}): Record<string, unknown> {
  return {
    format: 'ai-core-settings',
    version: 1,
    connections: connections.map(c => ({ ...pick(c, EXPORTED), params: pick(c.params, PARAMS), needs_key: c.spec.key === 'required' })),
    routing,
    limits,
  }
}

export function importSettings(data: unknown): Connection[] {
  const file = data as { format?: unknown; version?: unknown; connections?: unknown } | null
  if (file?.format !== 'ai-core-settings' || file.version !== 1) throw new AiError('bad-request', 'not an ai-core settings file')
  const list = Array.isArray(file.connections) ? (file.connections as Record<string, unknown>[]) : []
  return list.map(c => connection({ ...pick(c, EXPORTED), params: pick(asRecord(c['params']), PARAMS) } as unknown as ConnectionSettings))
}

const asRecord = (v: unknown): object => (v !== null && typeof v === 'object' ? v : {})
