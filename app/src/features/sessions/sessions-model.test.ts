import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import { listSessions, revokeSession } from './sessions-model.ts'

const session = (id: string, current: boolean, lastUsedAt: string | null) => ({
  id,
  device: current ? 'iPhone' : 'gym-import',
  createdAt: '2026-11-01T10:00:00.000Z',
  expiresAt: '2026-12-31T10:00:00.000Z',
  lastUsedAt,
  current,
})

describe('sessions', () => {
  it('user can list and revoke only their own sessions', async () => {
    const api = fakeApi({
      'GET /v1/sessions': {
        kind: 'ok',
        status: 200,
        body: {
          sessions: [
            session('s2', false, '2026-12-04T10:00:00.000Z'),
            session('s1', true, null),
            { id: 3 },
          ],
        },
      },
      'DELETE /v1/sessions/s2': { kind: 'ok', status: 204, body: null },
      'DELETE /v1/sessions/other': { kind: 'refused', status: 404, code: 'not_found' },
    })
    const listed = await listSessions(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    // This device first, then the most recently used; malformed rows are dropped.
    expect(listed.sessions.map((s) => s.id)).toEqual(['s1', 's2'])
    let signedOut = 0
    const signOut = () => {
      signedOut += 1
    }
    expect(await revokeSession(api, listed.sessions[1] as never, signOut)).toEqual({ kind: 'done' })
    expect(signedOut).toBe(0)
    expect(await revokeSession(api, { ...session('other', false, null) }, signOut)).toEqual({
      kind: 'failed',
      message: 'That session was already signed out.',
    })
  })

  it('signing out this device also signs out here', async () => {
    const api = fakeApi({ 'DELETE /v1/sessions/s1': { kind: 'ok', status: 204, body: null } })
    let signedOut = 0
    const result = await revokeSession(api, session('s1', true, null), () => {
      signedOut += 1
    })
    expect(result).toEqual({ kind: 'done' })
    expect(signedOut).toBe(1)
  })
})
