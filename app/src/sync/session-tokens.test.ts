import { describe, expect, it } from 'vitest'
import { createSessionTokens, decodeSession, encodeSession, originOf } from './session-tokens.ts'

const BUILD = 'https://build.example.ts.net'
const OTHER = 'https://other.example.ts.net'

function keychain(initial: string | null = null) {
  const k = {
    value: initial,
    writes: 0,
    get: () => k.value,
    set: (v: string | null) => {
      k.value = v
      k.writes += 1
    },
  }
  return k
}

describe('session tokens (one keychain value, bound to an origin)', () => {
  it('stores the token and its origin as one keychain value', () => {
    let url = OTHER
    const raw = keychain()
    const tokens = createSessionTokens(raw, () => url, BUILD)
    tokens.set('tok-y')
    expect(raw.writes).toBe(1)
    expect(decodeSession(raw.value, BUILD)).toEqual({ token: 'tok-y', origin: originOf(OTHER) })
    tokens.set(null)
    expect(raw.writes).toBe(2)
    expect(raw.value).toBeNull()
    url = BUILD
    void url
  })

  it('migrates a bare token from older builds to the build address', () => {
    expect(decodeSession('legacy-token', BUILD)).toEqual({
      token: 'legacy-token',
      origin: originOf(BUILD),
    })
    let url = BUILD
    const tokens = createSessionTokens(keychain('legacy-token'), () => url, BUILD)
    expect(tokens.get()).toBe('legacy-token')
    url = OTHER
    expect(tokens.get()).toBeNull()
  })

  it('a missing or mismatched origin means no token is attached', () => {
    expect(decodeSession('{"token":"t"}', BUILD)).toBeNull()
    expect(decodeSession('{"token":"t","origin":5}', BUILD)).toBeNull()
    expect(decodeSession('{not json', BUILD)).toBeNull()
    const tokens = createSessionTokens(
      keychain(encodeSession({ token: 't', origin: originOf(OTHER) })),
      () => BUILD,
      BUILD,
    )
    expect(tokens.get()).toBeNull()
    expect(tokens.tokenFor(`${BUILD}/v1/sync/pull`)).toBeNull()
    expect(tokens.tokenFor(`${OTHER}/v1/sync/pull`)).toBeNull() // not the current address either
  })

  it('hands the token only to requests for the origin that issued it', () => {
    const tokens = createSessionTokens(keychain(), () => OTHER, BUILD)
    tokens.set('tok', originOf(OTHER))
    expect(tokens.tokenFor(`${OTHER}/v1/exercise-images/x/0`)).toBe('tok')
    expect(tokens.tokenFor(`${BUILD}/v1/exercise-images/x/0`)).toBeNull()
    expect(tokens.tokenFor(`${OTHER}.evil.test/v1/x`)).toBeNull()
  })

  it('a token bound to another origin than the current address is refused', () => {
    // A login that went to BUILD while the address changed to OTHER in the meantime.
    const tokens = createSessionTokens(keychain(), () => OTHER, BUILD)
    tokens.set('old-host-token', originOf(BUILD))
    expect(tokens.get()).toBeNull()
    expect(tokens.tokenFor(`${OTHER}/v1/sync/pull`)).toBeNull()
  })
})
