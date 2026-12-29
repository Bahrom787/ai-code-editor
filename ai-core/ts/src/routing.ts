/**
 * Choosing a model by the kind of question. Optional: off until the user turns it on.
 *
 * Rules that never bend: a model picked by hand wins; a request never moves to a network farther from
 * the user's computer than the one they chose, unless they allowed that connection.
 */
import { routing as DATA } from './contract.ts'
import type { ErrorCode } from './errors.ts'
import { farther } from './network.ts'
import type { Connection } from './registry.ts'
import { windowOf, type ModelInfo } from './types.ts'

export type Category = keyof typeof DATA.categories
export const CATEGORIES = Object.keys(DATA.categories) as Category[]
const RULES = DATA.rules.map(([category, pattern, ...flags]) => ({ category: category as Category, pattern: new RegExp(pattern, (flags as string[]).includes('case') ? '' : 'i') }))
const SAMPLE = 4000 // characters looked at

/** The category of a question and how it was found: hint (the application knows), rule or default. */
export function classify(text: string, { documents = false, hint }: { documents?: boolean; hint?: string } = {}): { category: Category; how: 'hint' | 'rule' | 'default' } {
  if (hint && (CATEGORIES as string[]).includes(hint)) return { category: hint as Category, how: 'hint' }
  if (documents) return { category: 'documents', how: 'rule' }
  const sample = text.slice(0, SAMPLE)
  const found = RULES.find(r => r.pattern.test(sample))
  return found ? { category: found.category, how: 'rule' } : { category: 'quick', how: 'default' }
}

export interface Routes {
  enabled: boolean
  table: Partial<Record<Category, { connection?: string; model?: string }>>
  /** Connections on the internet that routing and fallback may use. The user adds them one by one. */
  allowed?: readonly string[]
}

export interface Decision {
  connection: Connection
  model: string
  category: Category
  reason: 'manual' | 'off' | 'no-route' | 'routed' | 'needs-consent' | 'not-capable'
  /** The connection a route pointed to, when it was not used. */
  wanted?: string
}

const mayGo = (current: Connection, target: Connection, allowed: readonly string[]): boolean =>
  target.id === current.id || !farther(target.network, current.network) || allowed.includes(target.id)

export interface Needs {
  images?: boolean
  tools?: boolean
  tokens?: number
}

/** False only when the server says the model cannot do it. Unknown is not a refusal. */
export function capable(info: ModelInfo | undefined, { images, tools, tokens }: Needs): boolean {
  const window = windowOf(info)
  return !((images && info?.images === false) || (tools && info?.tools === false) || (tokens && window && tokens > window))
}

export function route(
  text: string,
  current: Connection,
  connections: readonly Connection[],
  routes: Routes,
  options: Needs & { manual?: boolean; hint?: string; documents?: boolean; info?: (connection: string, model: string) => ModelInfo | undefined } = {},
): Decision {
  const { category } = classify(text, options)
  const stay = (reason: Decision['reason'], wanted?: string): Decision => ({ connection: current, model: current.model, category, reason, ...(wanted ? { wanted } : {}) })
  if (options.manual) return stay('manual')
  if (!routes.enabled) return stay('off')
  const entry = routes.table[category]
  const target = connections.find(c => c.id === (entry?.connection ?? current.id))
  const model = entry?.model || target?.model
  if (!entry || !target || !model) return stay('no-route')
  if (!mayGo(current, target, routes.allowed ?? [])) return stay('needs-consent', target.id)
  if (!capable(options.info?.(target.id, model), options)) return stay('not-capable', target.id)
  return { connection: target, model, category, reason: 'routed' }
}

const FALLBACK: readonly ErrorCode[] = ['unreachable', 'timeout', 'server', 'rate-limited', 'model-not-found', 'no-model-loaded', 'out-of-memory', 'no-credits']

/** Whether a failed request may go to the backup model instead. */
export const fallbackAllowed = (current: Connection, backup: Connection | undefined, code: ErrorCode, allowed: readonly string[] = []): boolean =>
  !!backup && FALLBACK.includes(code) && backup !== current && mayGo(current, backup, allowed)
