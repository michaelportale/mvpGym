import { describe, expect, it } from 'vitest'
import { clientKey } from './client-key.ts'

describe('clientKey', () => {
  it('a direct connection is its own address, whatever header it sends', () => {
    expect(clientKey('192.0.2.1', undefined)).toBe('192.0.2.1')
    expect(clientKey('192.0.2.1', '203.0.113.7')).toBe('192.0.2.1')
    expect(clientKey(undefined, undefined)).toBe('local')
  })

  it('a direct connection is grouped the same way as one through the proxy', () => {
    for (const address of ['::ffff:192.0.2.1', '2001:db8:1:2:aaaa::1', '192.0.2.1'])
      expect(clientKey(address, undefined)).toBe(clientKey('127.0.0.1', address))
  })

  it('without a forwarded address the machine itself is the visitor', () => {
    for (const loopback of ['127.0.0.1', '::1'])
      expect(clientKey(loopback, undefined)).toBe(loopback)
  })

  it('behind the proxy on this machine it is the visitor the proxy named', () => {
    for (const loopback of ['127.0.0.1', '::1', '::ffff:127.0.0.1'])
      expect(clientKey(loopback, '203.0.113.7')).toBe('203.0.113.7')
  })

  it('takes the last address, the one the nearest proxy added', () => {
    expect(clientKey('127.0.0.1', '10.0.0.1, 203.0.113.7')).toBe('203.0.113.7')
    expect(clientKey('127.0.0.1', ['10.0.0.1', '203.0.113.7'])).toBe('203.0.113.7')
  })

  it('falls back to the peer when the header is not an address', () => {
    for (const bad of ['', 'unknown', '203.0.113.7:80', 'x'.repeat(5000)])
      expect(clientKey('127.0.0.1', bad)).toBe('127.0.0.1')
  })

  it('an IPv6 visitor is their /48, which one person can hold all of', () => {
    const key = clientKey('127.0.0.1', '2001:db8:1:2:aaaa::1')
    expect(clientKey('127.0.0.1', '2001:DB8:1:ffff:bbbb:cccc:dddd:2')).toBe(key)
    expect(clientKey('127.0.0.1', '2001:db8:2:2::1')).not.toBe(key)
    expect(clientKey('127.0.0.1', '2001:db8::1')).toBe(clientKey('127.0.0.1', '2001:db8:0:0:9::'))
    expect(clientKey('127.0.0.1', '::ffff:203.0.113.7')).toBe('203.0.113.7')
  })
})
