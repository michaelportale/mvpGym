import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  COACH_PRESET,
  createToken,
  DEFAULT_EXPIRY_DAYS,
  listTokens,
  revokeToken,
  SCOPE_CHOICES,
  tokenFormError,
  tokenState,
} from './tokens-model.ts'

const SUMMARY = {
  id: 't1',
  name: 'Coach',
  scopes: ['training:read', 'routines:write'],
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2027-03-01T10:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
}
const SECRET = 'gnt_secret_value_0123456789'

describe('agent tokens', () => {
  it('token secret is only in the creation result and never persisted locally', async () => {
    const api = fakeApi({
      'POST /v1/tokens': { kind: 'ok', status: 201, body: { ...SUMMARY, token: SECRET } },
      'GET /v1/tokens': { kind: 'ok', status: 200, body: { tokens: [SUMMARY] } },
    })
    const created = await createToken(api, {
      name: 'Coach',
      scopes: COACH_PRESET,
      expiresInDays: 90,
    })
    expect(created).toMatchObject({ kind: 'created', secret: SECRET })
    if (created.kind !== 'created') throw new Error('not created')
    expect(JSON.stringify(created.token)).not.toContain(SECRET) // the summary never holds it
    const listed = await listTokens(api)
    expect(JSON.stringify(listed)).not.toContain(SECRET)
    expect(api.calls[0]?.body).toEqual({
      name: 'Coach',
      scopes: ['training:read', 'routines:write'],
      expiresInDays: 90,
    })
  })

  it('coach preset reads training and writes routines only, and expiry defaults to 90 days', () => {
    expect([...COACH_PRESET]).toEqual(['training:read', 'routines:write'])
    expect(DEFAULT_EXPIRY_DAYS).toBe(90)
    expect(SCOPE_CHOICES.find((s) => s.scope === 'workouts:delete')?.off).toBe(true)
    expect(SCOPE_CHOICES.find((s) => s.scope === 'body:delete')?.off).toBe(true)
  })

  it('a token needs a name, a scope and an expiry of 1 to 365 days', () => {
    const ok = { name: 'Coach', scopes: COACH_PRESET, expiresInDays: 30 }
    expect(tokenFormError(ok)).toBeNull()
    expect(tokenFormError({ ...ok, name: '  ' })).toBe('Give the token a name.')
    expect(tokenFormError({ ...ok, scopes: [] })).toBe('Pick at least one permission.')
    expect(tokenFormError({ ...ok, expiresInDays: 0 })).toBe('Choose an expiry from 1 to 365 days.')
    expect(tokenFormError({ ...ok, expiresInDays: 400 })).not.toBeNull()
    expect(tokenFormError({ ...ok, expiresInDays: Number.NaN })).not.toBeNull()
  })

  it('lists, and revokes by id, with plain-words failures', async () => {
    const api = fakeApi({
      'DELETE /v1/tokens/t1': { kind: 'ok', status: 204, body: null },
      'GET /v1/tokens': { kind: 'offline' },
      'POST /v1/tokens': { kind: 'refused', status: 409, code: 'too_many_tokens' },
    })
    expect(await revokeToken(api, 't1')).toEqual({ kind: 'done' })
    expect(await listTokens(api)).toEqual({
      kind: 'failed',
      message: "Can't reach the server. Try again when you're online.",
    })
    const refused = await createToken(api, {
      name: 'x',
      scopes: ['training:read'],
      expiresInDays: 1,
    })
    expect(refused).toEqual({
      kind: 'failed',
      message: 'You already have 20 live tokens. Revoke one first.',
    })
  })

  it('says whether a token is active, expired or revoked', () => {
    const now = Date.parse('2026-12-05T00:00:00Z')
    expect(tokenState(SUMMARY, now)).toBe('active')
    expect(tokenState({ ...SUMMARY, expiresAt: '2026-12-04T00:00:00Z' }, now)).toBe('expired')
    expect(tokenState({ ...SUMMARY, revokedAt: '2026-12-02T00:00:00Z' }, now)).toBe('revoked')
  })
})
