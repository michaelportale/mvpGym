import type { RowReader } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  agentChangeRows,
  listAgentMutations,
  revertAgentMutation,
  undoApproval,
} from './review-model.ts'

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
  reason: 'More volume for the bench block',
  rows: [{ table: 'routine_items', id: 'ri1' }],
}

describe('agent review', () => {
  it('agent-attributed mutations list in app with the token name, what changed and the reason', async () => {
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
              reason: null,
            },
            { ...ROW, id: 'm-old', reason: undefined },
            { ...ROW, id: 'm-odd', reason: 42 },
            { ...ROW, id: 'm-blank', reason: '  ' },
            { broken: true },
          ],
        },
      },
    })
    const listed = await listAgentMutations(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    expect(listed.mutations.map((m) => [m.id, m.reason])).toEqual([
      ['m1', 'More volume for the bench block'],
      ['m0', null],
      ['m-old', null],
      ['m-odd', null],
      ['m-blank', null],
    ])
    const rows = agentChangeRows(listed.mutations.slice(0, 2), view)
    expect(rows).toEqual([
      {
        id: 'm1',
        what: 'Routine exercise edit',
        who: 'Coach',
        when: '2026-12-04T09:00:00.000Z',
        reverted: false,
        canRevert: true,
        reason: 'More volume for the bench block',
      },
      {
        id: 'm0',
        what: 'New exercise: Sled',
        who: 'A deleted token',
        when: '2026-12-04T09:00:00.000Z',
        reverted: true,
        canRevert: false,
        reason: null,
      },
    ])
  })

  it('an approved proposal is listed as the owner’s own, and undone by its id', async () => {
    const approval = {
      ...ROW,
      id: 'm9',
      name: 'decideProposal',
      args: { id: 'p1', decision: 'approve' },
      tokenId: null,
      tokenName: null,
      reason: null,
    }
    const page = { kind: 'ok' as const, status: 200, body: { mutations: [ROW, approval] } }
    const api = fakeApi({
      'GET /v1/agent-mutations?limit=50': page,
      'GET /v1/agent-mutations?limit=200': page,
      'POST /v1/agent-mutations/m9/revert': { kind: 'ok', status: 200, body: {} },
    })
    const listed = await listAgentMutations(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    const titled: RowReader = { ...view, read: () => ({ id: 'p1', title: 'Rename the leg day' }) }
    expect(agentChangeRows(listed.mutations, titled)[1]).toMatchObject({
      what: 'Approved: Rename the leg day',
      who: 'you',
    })
    expect((await undoApproval(api, 'p1')).kind).toBe('done')
    expect(await undoApproval(api, 'p2')).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('has not reached the server yet'),
    })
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
