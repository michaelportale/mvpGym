import { isIP } from 'node:net'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** The visitor's address as the sign-in limit counts it, or null when `text` is not one. */
function visitor(text: string): string | null {
  const address = text.replace(/^::ffff:(?=\d+\.)/i, '')
  const version = isIP(address)
  if (version !== 6) return version === 4 ? address : null
  // One person can hold a whole /48 (65,536 networks), so they are counted by it. Neighbours who
  // share one also share its limits, on sign-ins and on open requests.
  const [head = '', tail] = address.toLowerCase().split('%', 1)[0]?.split('::') ?? []
  const before = head === '' ? [] : head.split(':')
  const after = tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - before.length - after.length)
  const groups = [...before, ...Array<string>(zeros).fill('0'), ...after]
  return `${groups
    .slice(0, 3)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/48`
}

/**
 * Who a sign-in attempt is counted against. Tailscale Serve and Funnel reach this server from
 * the same machine and set `X-Forwarded-For` to the real visitor, replacing whatever the visitor
 * sent. So the header is read only on a loopback connection, and only its last address, the one
 * the nearest proxy added. Without this every visitor would share one limit, and a stranger's
 * wrong guesses would lock the owner out.
 */
export function clientKey(
  peer: string | undefined,
  forwardedFor: string | string[] | undefined,
): string {
  if (peer === undefined) return 'local'
  if (!LOOPBACK.has(peer)) return visitor(peer) ?? peer
  if (forwardedFor === undefined) return peer
  const last = String(forwardedFor).split(',').at(-1)?.trim() ?? ''
  return visitor(last) ?? peer
}
