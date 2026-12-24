import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import { listSecurityEvents, tokenUses } from './audit-model.ts'

const event = (seq: number, kind: string, detail: Record<string, unknown> = {}) => ({
  seq,
  at: `2026-12-0${seq}T10:00:00.000Z`,
  kind,
  detail,
})

describe('security events (F12)', () => {
  it('lists your own sign-ins, failed sign-ins and token events, newest first', async () => {
    const api = fakeApi({
      'GET /v1/audit?limit=50': {
        kind: 'ok',
        status: 200,
        body: {
          events: [
            event(2, 'login.failed'),
            event(5, 'token.revoked', { tokenId: 't1', by: 'operator' }),
            event(1, 'login.ok'),
            event(4, 'token.created', { tokenId: 't1', scopes: ['workouts:read', 'sets:write'] }),
            event(3, 'login.failed', { reason: 'disabled' }),
            event(6, 'something.new'),
            { seq: 'x', at: 'nope', kind: 3 },
          ],
        },
      },
    })
    const listed = await listSecurityEvents(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    expect(listed.events.map((e) => [e.seq, e.title, e.detail, e.warning])).toEqual([
      [6, 'something.new', null, false],
      [5, 'Agent token revoked', 'By the server operator', false],
      [4, 'Agent token created', 'Access: workouts:read, sets:write', false],
      [3, 'Failed sign-in', 'The account was disabled', true],
      [2, 'Failed sign-in', 'The password did not match', true],
      [1, 'Signed in', null, false],
    ])
    expect(api.calls).toEqual([{ method: 'GET', path: '/v1/audit?limit=50', body: undefined }])
  })

  it('an invited account reads its invite, its password setup and a refused setup code in words', async () => {
    const api = fakeApi({
      'GET /v1/audit?limit=50': {
        kind: 'ok',
        status: 200,
        body: {
          events: [
            event(1, 'account.invited'),
            event(2, 'login.failed', { reason: 'setup' }),
            event(3, 'account.setup'),
            event(4, 'login.ok'),
            event(5, 'account.signup'),
          ],
        },
      },
    })
    const listed = await listSecurityEvents(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    expect(listed.events.map((e) => [e.seq, e.title, e.detail, e.warning])).toEqual([
      [5, 'Account created', 'In the app', false],
      [4, 'Signed in', null, false],
      [3, 'Password set', 'With a setup code', false],
      [2, 'Failed sign-in', 'A setup code was not accepted', true],
      [1, 'Account invited', 'By the server operator', false],
    ])
  })

  it('an unreachable server or a refusal reads as words, never a raw code', async () => {
    expect(
      await listSecurityEvents(fakeApi({ 'GET /v1/audit?limit=50': { kind: 'offline' } })),
    ).toEqual({ kind: 'failed', message: "Can't reach the server. Try again when you're online." })
    expect(
      await listSecurityEvents(
        fakeApi({ 'GET /v1/audit?limit=50': { kind: 'refused', status: 403, code: 'forbidden' } }),
      ),
    ).toEqual({ kind: 'failed', message: 'The server refused this.' })
    const empty = await listSecurityEvents(
      fakeApi({ 'GET /v1/audit?limit=50': { kind: 'ok', status: 200, body: {} } }),
    )
    expect(empty).toEqual({ kind: 'ok', events: [] })
  })

  it('token use: each agent token with its last use, most recent first', () => {
    const token = (
      id: string,
      lastUsedAt: string | null,
      revokedAt: string | null = null,
      expiresAt = '2027-01-01T10:00:00.000Z',
    ) => ({
      id,
      name: `Coach ${id}`,
      scopes: ['training:read'],
      createdAt: '2026-11-01T10:00:00.000Z',
      expiresAt,
      lastUsedAt,
      revokedAt,
    })
    const now = Date.parse('2026-12-07T10:00:00.000Z')
    expect(
      tokenUses(
        [
          token('a', null),
          token('b', '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z'),
          token('c', '2026-12-05T10:00:00.000Z'),
          token('d', '2026-11-20T10:00:00.000Z', null, '2026-12-06T10:00:00.000Z'),
        ],
        now,
      ),
    ).toEqual([
      { id: 'c', name: 'Coach c', lastUsedAt: '2026-12-05T10:00:00.000Z', status: null },
      { id: 'b', name: 'Coach b', lastUsedAt: '2026-12-01T10:00:00.000Z', status: 'Revoked' },
      { id: 'd', name: 'Coach d', lastUsedAt: '2026-11-20T10:00:00.000Z', status: 'Expired' },
      { id: 'a', name: 'Coach a', lastUsedAt: null, status: null },
    ])
  })
})
