import type { RowReader } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import { agentChangeRows, listAgentMutations, revertAgentMutation } from './review-model.ts'

const view: RowReader = { read: () => undefined, readArchived: () => undefined, list: () => [] }
const ROW = {
  id: 'm1',
  name: 'updateRoutineItem',
  args: { id: 'ri1', patch: { sets: 4 } },
  tokenId: 't1',
  tokenName: 'Coach',
  appliedAt: '2026-12-04T09:00:00.000Z',
  appliedSeq: 12,
  revertedAt: null,
  rows: [{ table: 'routine_items', id: 'ri1' }],
}

describe('agent review', () => {
  // F10's "agent-attributed mutations list in app with reason" is NOT met: the server's agent
  // mutation list has no reason field (contract Q4). Open owner item; no reason is shown or faked.
  it('agent-attributed mutations list in app with the token name and what changed', async () => {
    const api = fakeApi({
      'GET /v1/agent-mutations?limit=50': {
        kind: 'ok',
        status: 200,
        body: {
          mutations: [
            ROW,
            {
              ...ROW,
              id: 'm0',
              name: 'createExercise',
              args: { id: 'e', name: 'Sled' },
              tokenName: null,
              revertedAt: '2026-12-04T10:00:00.000Z',
              appliedSeq: 11,
            },
            { broken: true },
          ],
        },
      },
    })
    const listed = await listAgentMutations(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    const rows = agentChangeRows(listed.mutations, view)
    expect(rows).toEqual([
      {
        id: 'm1',
        what: 'Routine exercise edit',
        who: 'Coach',
        when: '2026-12-04T09:00:00.000Z',
        reverted: false,
        canRevert: true,
      },
      {
        id: 'm0',
        what: 'New exercise: Sled',
        who: 'A deleted token',
        when: '2026-12-04T09:00:00.000Z',
        reverted: true,
        canRevert: false,
      },
    ])
  })

  it('revert of a routine item later edited by the person is refused with a reason', async () => {
    const api = fakeApi({
      'POST /v1/agent-mutations/m1/revert': {
        kind: 'refused',
        status: 409,
        code: 'revert_conflict',
      },
      'POST /v1/agent-mutations/m2/revert': { kind: 'ok', status: 200, body: { id: 'm2' } },
      'POST /v1/agent-mutations/m3/revert': {
        kind: 'refused',
        status: 409,
        code: 'already_reverted',
      },
    })
    expect(await revertAgentMutation(api, 'm1')).toEqual({
      kind: 'failed',
      message:
        'Not undone: you or another change edited this since the agent did, so undoing it would lose that work.',
    })
    expect(await revertAgentMutation(api, 'm2')).toEqual({ kind: 'done' })
    expect(await revertAgentMutation(api, 'm3')).toEqual({
      kind: 'failed',
      message: 'This change was already undone.',
    })
  })
})
