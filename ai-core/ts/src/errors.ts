/** One set of error codes for every provider. Applications show `message(...)` or their own words. */
import { classify as RULES, messages as MESSAGES } from './contract.ts'

export type ErrorCode = keyof typeof MESSAGES
export type Language = 'ru' | 'en' | 'uz'

const codes: Record<string, ErrorCode> = RULES.codes
const statuses: Record<string, ErrorCode> = RULES.status
const text = RULES.text.map(([code, pattern]) => [code, new RegExp(pattern, 'i')] as const)

export interface AiErrorInfo {
  status?: number
  retry_after?: number
  never_sent?: boolean
}

export class AiError extends Error {
  readonly code: ErrorCode
  /** The server's own words, cut short. */
  readonly detail: string
  readonly status: number | undefined
  readonly retry_after: number | undefined
  /** The server was not reached: nothing left this computer. */
  readonly never_sent: boolean

  constructor(code: ErrorCode, detail = '', info: AiErrorInfo = {}) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'AiError'
    this.code = code
    this.detail = detail.slice(0, 300)
    this.status = info.status
    this.retry_after = info.retry_after
    this.never_sent = info.never_sent ?? false
  }

  get retryable(): boolean {
    return MESSAGES[this.code].retry
  }
}

export function message(error: AiError | ErrorCode, language: Language = 'ru', values: { name?: string; model?: string } = {}): string {
  const entry = MESSAGES[typeof error === 'string' ? error : error.code]
  return entry[language].replaceAll('{name}', values.name || '?').replaceAll('{model}', values.model || '?')
}

type Json = Record<string, unknown>
export const asObject = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** The machine-readable code and the text of an error, or null when the data is not an error. */
export function errorOf(data: unknown): [string | null, string] | null {
  const top = asObject(Array.isArray(data) ? data[0] : data) // Gemini wraps some errors in a list
  const err = top['error']
  if (err === undefined || err === null) {
    const said = str(top['message']) ?? str(top['detail'])
    return said !== null && top['choices'] === undefined ? [null, said.slice(0, 300)] : null
  }
  if (!err) return null
  if (typeof err !== 'object') return [null, String(err).slice(0, 300)]
  const e = asObject(err)
  const said = (str(e['message']) ?? '').slice(0, 300)
  const meta = asObject(e['metadata'])
  if (meta['limit_usd'] !== undefined || meta['limit_source']) return ['insufficient_quota', said]
  const known = [e['code'], meta['error_type'], asObject(e['details'])['error_code'], e['type']].find(c => typeof c === 'string' && c in codes)
  return [str(known) ?? str(e['code']), said]
}

export function bodyError(body: string): [string | null, string] {
  const trimmed = body.trim()
  try {
    return errorOf(JSON.parse(trimmed)) ?? [null, trimmed.slice(0, 300)]
  } catch {
    return [null, trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)]
  }
}

export function classifyText(said: string): ErrorCode | null {
  const t = said.replaceAll('’', "'")
  return text.find(([, pattern]) => pattern.test(t))?.[0] ?? null
}

/** The code for an error the server put into its answer. */
export function classifyKnown(code: string | null, said: string, status: unknown, otherwise: ErrorCode): ErrorCode {
  return (code !== null ? codes[code] : undefined) ?? classifyText(said) ?? statuses[String(status)] ?? otherwise
}

function retryAfter(value: string | null | undefined): number | undefined {
  const seconds = value ? Number(value) : NaN // an HTTP date is treated as not given
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

export function classifyHttp(status: number, body: string, headers: Record<string, string> = {}): AiError {
  const [code, said] = bodyError(body)
  const wait = Object.entries(headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1]
  const found = status === 401 ? 'unauthorized' : status === 402 ? 'no-credits' : classifyKnown(code, said, status, status >= 500 ? 'server' : 'bad-request')
  const retry_after = retryAfter(wait)
  return new AiError(found, said || `HTTP ${status}`, { status, ...(retry_after !== undefined ? { retry_after } : {}) })
}
