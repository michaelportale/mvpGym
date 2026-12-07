import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import { listSecurityEvents } from './audit-model.ts'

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
      [2, 'Failed sign-in', 'The password or passkey did not match', true],
      [1, 'Signed in', null, false],
    ])
    expect(api.calls).toEqual([{ method: 'GET', path: '/v1/audit?limit=50', body: undefined }])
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
})
