import { describe, expect, it } from 'vitest'
import {
  applyUndoable,
  createMemoryStore,
  createTrainingTx,
  InvalidMutationError,
  proposalRow,
  trainingMutations,
} from './index.ts'

const id = (n: number) => `018f693a-db81-7f20-b82c-${String(n).padStart(12, '0')}`
const NOW = '2026-12-09T10:00:00.000Z'

function world() {
  const store = createMemoryStore()
  // As the replica and the server run a mutation: a throw undoes everything it wrote.
  const run = (name: string, args: unknown) => {
    const definition = trainingMutations.find((d) => d.name === name)
    if (!definition) throw new Error(`no mutation ${name}`)
    return applyUndoable(store, (backend) =>
      (definition.run as (tx: unknown, input: unknown, ctx: undefined) => unknown)(
        createTrainingTx(backend, NOW),
        args,
        undefined,
      ),
    )
  }
  const proposals = () => store.list('proposals').map((row) => proposalRow.parse(row))
  return { store, run, proposals }
}

const routine = { id: id(1), name: 'Legs', note: null }
const rename = { name: 'updateRoutine', args: { id: id(1), patch: { name: 'Legs A' } } }
const proposal = (n: number, changes: unknown[], extra: Record<string, unknown> = {}) => ({
  id: id(n),
  title: 'Rename the leg day',
  why: 'Two leg days need different names.',
  citation: 'Owner preference',
  changes,
  ...extra,
})

describe('coach proposals (step 8b)', () => {
  it('stores a proposal as pending and changes nothing', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    expect(w.proposals()).toEqual([
      {
        id: id(10),
        createdAt: NOW,
        status: 'pending',
        version: 1,
        supersedes: null,
        title: 'Rename the leg day',
        why: 'Two leg days need different names.',
        citation: 'Owner preference',
        changes: [rename],
        decidedAt: null,
      },
    ])
    expect(w.store.list('routines')[0]?.name).toBe('Legs')
  })

  it('declining applies nothing', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    w.run('decideProposal', { id: id(10), decision: 'decline' })
    expect(w.proposals()[0]).toMatchObject({ status: 'declined', decidedAt: NOW })
    expect(w.store.list('routines')[0]?.name).toBe('Legs')
  })

  it('approving runs every change through its normal mutation', () => {
    const w = world()
    w.run('createRoutine', routine)
    const add = { name: 'createRoutine', args: { id: id(2), name: 'Push', note: null } }
    w.run('proposeChange', proposal(10, [rename, add]))
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    expect(w.proposals()[0]).toMatchObject({ status: 'approved', decidedAt: NOW })
    expect(
      w.store
        .list('routines')
        .map((r) => r.name)
        .sort(),
    ).toEqual(['Legs A', 'Push'])
  })

  it('refuses to decide twice', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    w.run('decideProposal', { id: id(10), decision: 'decline' })
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow(
      InvalidMutationError,
    )
    expect(w.store.list('routines')[0]?.name).toBe('Legs')
  })

  it('refuses a change it could never apply, when it is proposed', () => {
    const w = world()
    const bad = (changes: unknown[]) => () => w.run('proposeChange', proposal(10, changes))
    expect(bad([{ name: 'noSuchMutation', args: {} }])).toThrow(/Unknown change/)
    expect(bad([{ name: 'updateRoutine', args: { id: id(1), patch: { nope: 1 } } }])).toThrow(
      /updateRoutine/,
    )
    // A proposal cannot approve or make proposals, and never carries heart-rate data.
    expect(bad([{ name: 'decideProposal', args: { id: id(9), decision: 'approve' } }])).toThrow(
      /Unknown change/,
    )
    expect(bad([{ name: 'proposeChange', args: proposal(11, [rename]) }])).toThrow(/Unknown change/)
    expect(
      bad([{ name: 'updateCardioSession', args: { id: id(5), patch: { avgHr: 150 } } }]),
    ).toThrow(/heart-rate/)
    expect(bad([])).toThrow()
    expect(w.proposals()).toEqual([])
  })

  it('a newer version replaces a pending proposal, which can no longer be approved', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    const better = { name: 'updateRoutine', args: { id: id(1), patch: { name: 'Legs, heavy' } } }
    w.run('proposeChange', proposal(11, [better], { supersedes: id(10) }))
    const [old, next] = w.proposals().sort((a, b) => a.id.localeCompare(b.id))
    expect(old).toMatchObject({ status: 'superseded' })
    expect(next).toMatchObject({ status: 'pending', version: 2, supersedes: id(10) })
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow(
      InvalidMutationError,
    )
    // Only a pending proposal can be replaced.
    expect(() => w.run('proposeChange', proposal(12, [rename], { supersedes: id(10) }))).toThrow(
      InvalidMutationError,
    )
  })

  it('an approval whose change no longer applies changes nothing at all', () => {
    const w = world()
    w.run('createRoutine', routine)
    const gone = { name: 'updateRoutine', args: { id: id(3), patch: { name: 'X' } } }
    w.run('proposeChange', proposal(10, [rename, gone]))
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow()
    // The first change was not kept, and the proposal is still there to decline or replace.
    expect(w.store.list('routines')[0]?.name).toBe('Legs')
    expect(w.proposals()[0]).toMatchObject({ status: 'pending', decidedAt: null })
  })
})
