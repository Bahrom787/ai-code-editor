/** `Transport` over `fetch`: Node, Electron, browsers, serverless functions and React Native. */
import { AiError } from './errors.ts'
import type { HttpResponse, Transport } from './gateway.ts'

const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
const TLS = /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO)/

function codesOf(error: unknown): string[] {
  const seen: string[] = []
  // Node hides the reason in `cause`, and in `errors` when it tried several addresses.
  const walk = (e: unknown, depth: number): void => {
    if (typeof e !== 'object' || e === null || depth > 4) return
    const { code, cause, errors } = e as { code?: unknown; cause?: unknown; errors?: unknown }
    if (typeof code === 'string') seen.push(code)
    walk(cause, depth + 1)
    if (Array.isArray(errors)) for (const one of errors) walk(one, depth + 1)
  }
  walk(error, 0)
  return seen
}

/** Pass another `fetch` where the application has rules about addresses or a proxy of its own. */
export function fetchTransport(fetcher: typeof fetch = (...args) => fetch(...args)): Transport {
  return {
    async open(request, { signal }): Promise<HttpResponse> {
      let response: Response
      try {
        response = await fetcher(request.url, {
          method: request.method,
          headers: request.headers,
          redirect: 'manual',
          signal,
          ...(request.body ? { body: JSON.stringify(request.body) } : {}),
        })
      } catch (error) {
        if (signal.aborted) throw error
        const codes = codesOf(error)
        if (codes.some(c => TLS.test(c))) throw new AiError('tls', codes[0], { never_sent: true })
        // A browser says only "Failed to fetch": the program is off, or it does not allow this page.
        throw new AiError('unreachable', codes[0] ?? String((error as Error).message ?? error), { never_sent: codes.some(c => NOT_CONNECTED.has(c)) })
      }
      return { status: response.status, headers: Object.fromEntries([...response.headers].map(([k, v]) => [k.toLowerCase(), v])), chunks: () => read(response, signal) }
    },
  }
}

async function* read(response: Response, signal: AbortSignal): AsyncGenerator<string> {
  if (!response.body) {
    yield await response.text() // React Native gives the answer whole
    return
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  try {
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>
      try {
        part = await reader.read()
      } catch (error) {
        if (signal.aborted) throw error
        return // a broken connection ends the stream; the reader sees that the answer is not complete
      }
      if (part.done) break
      yield decoder.decode(part.value, { stream: true })
    }
    yield decoder.decode()
  } finally {
    reader.releaseLock()
  }
}
