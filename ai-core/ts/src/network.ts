/** Where a server is, judged from its address alone: decides about plain http and about consent. */
export type Network = 'this-device' | 'private-network' | 'internet'

export const NETWORKS: readonly Network[] = ['this-device', 'private-network', 'internet']

function ipv4(host: string): [number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  return m && m.slice(1).every(n => Number(n) <= 255) ? [Number(m[1]), Number(m[2])] : null
}

export function networkOfHost(raw: string): Network {
  const host = raw.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return 'internet'
  // A container reaches the computer it runs on by this name.
  if (host === 'localhost' || host === 'host.docker.internal' || host.endsWith('.localhost') || host === '::1') return 'this-device'
  const v4 = ipv4(host)
  if (v4) {
    const [a, b] = v4
    if (a === 127) return 'this-device'
    // 100.64.0.0/10 is what Tailscale uses.
    const near = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
    return near ? 'private-network' : 'internet'
  }
  if (host.includes(':')) {
    const mapped = /^::ffff:(?:([\d.]+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(host)
    if (mapped?.[1]) return networkOfHost(mapped[1])
    if (mapped?.[2] && mapped[3]) {
      const [hi, lo] = [parseInt(mapped[2], 16), parseInt(mapped[3], 16)]
      return networkOfHost([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'))
    }
    return /^(?:f[cd][0-9a-f]{0,2}|fe[89ab][0-9a-f]?):/.test(host) ? 'private-network' : 'internet'
  }
  return /\.(local|ts\.net|lan|home\.arpa|internal|intranet|corp)$/.test(host) || !host.includes('.') ? 'private-network' : 'internet'
}

export function networkOfUrl(url: string): Network {
  try {
    return networkOfHost(new URL(url).hostname)
  } catch {
    return 'internet'
  }
}

/** Whether network `a` is farther from the user's computer than `b`. */
export const farther = (a: Network, b: Network): boolean => NETWORKS.indexOf(a) > NETWORKS.indexOf(b)
