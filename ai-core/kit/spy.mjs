// Every request of the kit goes through here: only addresses of this computer (or the one server the
// person named) are allowed, and what was sent can be looked at. Nothing of it is written to a file.
import { networkOfUrl } from '../ts/src/index.ts'

const real = globalThis.fetch
const sent = []
export const seen = { standIn: false, refused: [], requests: 0 }
const allowed = new Set()

export const allow = url => allowed.add(new URL(url).host)

export async function guarded(url, init = {}) {
  const address = new URL(String(url))
  if (networkOfUrl(address.href) !== 'this-device' && !allowed.has(address.host)) {
    seen.refused.push(address.hostname)
    throw new Error('the kit talks only to this computer')
  }
  seen.requests += 1
  if (init.body) sent.push(String(init.body))
  const response = await real(url, init)
  if (response.headers.get('x-ai-core-stand-in')) seen.standIn = true
  return response
}
globalThis.fetch = guarded

/** What was sent while `work` ran. */
export async function watching(work) {
  sent.length = 0
  const result = await work()
  return { result, sent: [...sent] }
}
