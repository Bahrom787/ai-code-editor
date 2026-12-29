/**
 * Limits on use. For paid services they protect the user's money; for a model on the user's own
 * computer they protect the computer: how many requests at once, how long, how large.
 *
 * Counters live in a store that the application provides, so several processes share them. The idea
 * and the defaults come from TEXTIME (api/_limits.js); its lesson was that counters in the memory of
 * one process do not limit a deployment with several.
 */
import { AiError, type ErrorCode } from './errors.ts'

export interface Store {
  /** Adds atomically and returns the new total. The key disappears `ttl` seconds after it was made. */
  add(key: string, amount: number, ttl: number): Promise<number>
}

/** For one process only: a desktop application, a single server, tests. `now` is in seconds. */
export class MemoryStore implements Store {
  private data = new Map<string, { total: number; until: number }>()
  private readonly now: () => number

  constructor(now: () => number = () => Date.now() / 1000) {
    this.now = now
  }

  async add(key: string, amount: number, ttl: number): Promise<number> {
    const now = this.now()
    if (this.data.size > 10_000) for (const [k, v] of this.data) if (v.until <= now) this.data.delete(k)
    const old = this.data.get(key)
    const entry = old && old.until > now ? { total: old.total + amount, until: old.until } : { total: amount, until: now + ttl }
    this.data.set(key, entry)
    return entry.total
  }
}

/** US dollars per million tokens, from the provider's list or entered by the user. */
export interface Price {
  input: number
  output: number
}
export const costOf = (price: Price, input: number, output: number): number => (input * price.input + output * price.output) / 1_000_000

export interface Limits {
  per_minute?: number
  per_day?: number
  /** Paid services only. */
  tokens_per_day?: number
  /** Paid services only. */
  usd_per_day?: number
  max_input_tokens?: number
  max_output_tokens?: number
  /** Default: 1 for a local model (or what the server says), 4 for a service. */
  parallel?: number
  /** How many may wait. Default 20. */
  queue?: number
  /** Default 2. */
  retries?: number
}

type Unit = 'requests' | 'tokens' | 'usd'
export interface Reservation {
  keys: { key: string; amount: number; ttl: number; unit: Unit }[]
  price: Price | undefined
  paid: boolean
}

export class LimitKeeper {
  private readonly store: Store
  private readonly now: () => number

  constructor(store: Store, now: () => number = () => Date.now() / 1000) {
    this.store = store
    this.now = now
  }

  /**
   * Counts a request before it is sent, at its largest possible cost. `subject` is whose limit it is
   * (a user id, an address). Throws limit-rate, limit-day or limit-budget; what was counted is then
   * given back.
   */
  async reserve(limits: Limits, r: { subject: string; provider: string; paid: boolean; input_tokens: number; output_tokens: number; price?: Price }): Promise<Reservation> {
    const now = this.now()
    const [minute, day] = [Math.floor(now / 60), Math.floor(now / 86400)]
    const [waitMinute, waitDay] = [Math.ceil((minute + 1) * 60 - now), Math.ceil((day + 1) * 86400 - now)]
    if (limits.max_input_tokens && r.input_tokens > limits.max_input_tokens) throw new AiError('context-overflow', `about ${r.input_tokens} tokens, the limit is ${limits.max_input_tokens}`)
    const checks: { key: string; amount: number; ttl: number; ceiling: number; code: ErrorCode; wait: number; unit: Unit }[] = []
    if (limits.per_minute) checks.push({ key: `ai:${r.subject}:minute:${minute}`, amount: 1, ttl: 120, ceiling: limits.per_minute, code: 'limit-rate', wait: waitMinute, unit: 'requests' })
    if (limits.per_day) checks.push({ key: `ai:${r.subject}:day:${day}`, amount: 1, ttl: 172800, ceiling: limits.per_day, code: 'limit-day', wait: waitDay, unit: 'requests' })
    if (r.paid && limits.tokens_per_day)
      checks.push({ key: `ai:${r.subject}:tokens:${day}`, amount: r.input_tokens + r.output_tokens, ttl: 172800, ceiling: limits.tokens_per_day, code: 'limit-day', wait: waitDay, unit: 'tokens' })
    if (r.paid && limits.usd_per_day !== undefined) {
      if (!r.price) throw new AiError('limit-budget', 'the price of this model is not known; enter it to use a budget')
      checks.push({ key: `ai:${r.subject}:usd:${r.provider}:${day}`, amount: costOf(r.price, r.input_tokens, r.output_tokens), ttl: 172800, ceiling: limits.usd_per_day, code: 'limit-budget', wait: waitDay, unit: 'usd' })
    }
    const keys: Reservation['keys'] = []
    for (const { key, amount, ttl, ceiling, code, wait, unit } of checks) {
      const total = await this.store.add(key, amount, ttl)
      keys.push({ key, amount, ttl, unit })
      if (total > ceiling + 1e-9) {
        for (const k of keys) await this.store.add(k.key, -k.amount, k.ttl)
        throw new AiError(code, '', { retry_after: wait })
      }
    }
    return { keys, price: r.price, paid: r.paid }
  }

  /** Replaces the reserved cost with the real one. Returns dollars spent, when the price is known. */
  async settle(held: Reservation, input: number, output: number, sent = true): Promise<number | null> {
    const cost = held.paid && held.price ? costOf(held.price, input, output) : null
    for (const { key, amount, ttl, unit } of held.keys) {
      const real = !sent ? 0 : unit === 'tokens' ? input + output : unit === 'usd' ? (cost ?? 0) : 1
      if (real !== amount) await this.store.add(key, real - amount, ttl)
    }
    return sent ? cost : null
  }
}

export const cancelled = (): AiError => new AiError('cancelled')

/**
 * A queue in front of one server: at most `size` requests at a time, first come, first served. A
 * waiting request leaves the queue when its signal aborts.
 */
export class Slots {
  size: number
  waiting: number
  active = 0
  readonly queue: (() => void)[] = []

  constructor(size: number, waiting: number) {
    this.size = Math.max(1, size)
    this.waiting = waiting
  }

  /** Resolves with the function that gives the slot back; calling it twice does no harm. */
  async take(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw cancelled()
    if (this.active >= this.size || this.queue.length) {
      if (this.queue.length >= this.waiting) throw new AiError('limit-queue')
      await new Promise<void>((resolve, reject) => {
        const turn = () => {
          signal?.removeEventListener('abort', leave)
          resolve() // the one who leaves hands the slot over, so `active` stays right
        }
        const leave = () => {
          this.queue.splice(this.queue.indexOf(turn), 1)
          reject(cancelled())
        }
        this.queue.push(turn)
        signal?.addEventListener('abort', leave, { once: true })
      })
    } else this.active += 1
    let held = true
    return () => {
      if (!held) return
      held = false
      const next = this.queue.shift()
      if (next) next()
      else this.active -= 1
    }
  }
}

/** Seconds to wait before trying again, or null when it should not be tried again. */
export function retryDelay(attempt: number, error: AiError, longest = 30): number | null {
  if (!error.retryable) return null
  if (error.retry_after !== undefined) return error.retry_after <= longest ? error.retry_after : null
  return Math.min(longest, 0.5 * 2 ** attempt)
}
