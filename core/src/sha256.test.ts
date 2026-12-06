import { describe, expect, it } from 'vitest'
import { sha256, sha256Hex } from './sha256.ts'

// FIPS 180-2 vectors plus a UTF-8 key and a multi-block input (checked against node:crypto).
describe('sha256', () => {
  it('matches the standard test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
  })

  it('hashes the utf-8 bytes of non-ascii text and inputs longer than one block', () => {
    expect(sha256Hex('strong|2026-11-01|18:00|push day é')).toBe(
      '89850f3363e4112d9e1505fbece7aee9eac3507e0f0f34f132d6a1614b3001a6',
    )
    expect(sha256Hex('a'.repeat(1000))).toBe(
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    )
  })

  it('returns 32 bytes', () => {
    expect(sha256('abc')).toHaveLength(32)
  })
})
