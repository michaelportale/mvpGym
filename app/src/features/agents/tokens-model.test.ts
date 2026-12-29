import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  COACH_PRESET,
  createToken,
  DEFAULT_EXPIRY_DAYS,
  listTokens,
  revokeToken,
  SCOPE_CHOICES,
  toggleScope,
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
      scopes: ['training:read', 'proposals:write'],
      expiresInDays: 90,
    })
  })

  it('coach preset reads training and only proposes changes, and expiry defaults to 90 days', () => {
    expect([...COACH_PRESET]).toEqual(['training:read', 'proposals:write'])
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

  it('a body or nutrition write permission always comes with its read permission', () => {
    // Ticking a write ticks the read; unticking the read unticks the write.
    expect(toggleScope(['training:read'], 'body:write')).toEqual([
      'training:read',
      'body:write',
      'body:read',
    ])
    expect(toggleScope(['body:read'], 'body:write')).toEqual(['body:read', 'body:write'])
    expect(toggleScope(['body:read', 'body:write', 'body:delete'], 'body:read')).toEqual([
      'body:delete',
    ])
    expect(toggleScope(['nutrition:read', 'nutrition:write'], 'nutrition:read')).toEqual([])
    // Everything else toggles alone.
    expect(toggleScope(['body:read', 'body:write'], 'body:write')).toEqual(['body:read'])
    expect(toggleScope(['training:read'], 'workouts:write')).toEqual([
      'training:read',
      'workouts:write',
    ])
    expect(toggleScope(['training:read', 'workouts:write'], 'training:read')).toEqual([
      'workouts:write',
    ])
    // A form that still asks for a write without its read is stopped before the request.
    expect(tokenFormError({ name: 'Scale', scopes: ['body:write'], expiresInDays: 30 })).toBe(
      'A permission to change body or nutrition data needs the one to read it.',
    )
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
