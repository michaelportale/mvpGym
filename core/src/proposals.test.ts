import { describe, expect, it } from 'vitest'
import {
  applyUndoable,
  createMemoryStore,
  createTrainingTx,
  InvalidMutationError,
  planRow,
  proposalRow,
  trainingMutations,
} from './index.ts'

const id = (n: number) => `018f693a-db81-7f20-b82c-${String(n).padStart(12, '0')}`
const NOW = '2026-12-09T10:00:00.000Z'

function world() {
  let now = NOW
  const store = createMemoryStore({ plan: planRow.parse({ id: id(90) }) })
  // As the replica and the server run a mutation: a throw undoes everything it wrote.
  const run = (name: string, args: unknown) => {
    const definition = trainingMutations.find((d) => d.name === name)
    if (!definition) throw new Error(`no mutation ${name}`)
    return applyUndoable(store, (backend) =>
      (definition.run as (tx: unknown, input: unknown, ctx: undefined) => unknown)(
        createTrainingTx(backend, now),
        args,
        undefined,
      ),
    )
  }
  const proposals = () => store.list('proposals').map((row) => proposalRow.parse(row))
  const later = (days: number) => {
    now = new Date(Date.parse(NOW) + days * 86_400_000).toISOString()
  }
  return { store, run, proposals, later }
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
        before: [{ name: 'Legs' }],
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

  it.each([
    ['week', { week: { ...planRow.parse({ id: id(90) }).week, fri: id(1) } }],
    ['overrides', { overrides: { '2026-12-11': id(1) } }],
    ['dayMarks', { dayMarks: { '2026-12-08': 'missed' } }],
    ['aims', { aims: { chest: { days: 2 } } }],
    ['adjustment', { adjustment: null }],
  ])('refuses to propose updatePlan with %s and names editPlan', (_field, patch) => {
    const w = world()
    const change = { name: 'updatePlan', args: { id: id(90), patch: { mode: 'week', ...patch } } }
    const propose = () => w.run('proposeChange', proposal(10, [rename, change]))
    expect(propose).toThrow(InvalidMutationError)
    expect(propose).toThrow(/editPlan/)
    expect(w.proposals()).toEqual([])
  })

  it('still takes the mode and the rotation through updatePlan, and any plan day through editPlan', () => {
    const w = world()
    const loop = { routineIds: [id(1)], passStartedAt: null }
    w.run(
      'proposeChange',
      proposal(10, [
        { name: 'updatePlan', args: { id: id(90), patch: { mode: 'rotation', loop } } },
        { name: 'editPlan', args: { id: id(90), patch: { overrides: { '2026-12-11': 'rest' } } } },
      ]),
    )
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    expect(w.store.list('plan')[0]).toMatchObject({
      mode: 'rotation',
      loop,
      overrides: { '2026-12-11': 'rest' },
    })
  })

  it('an updatePlan proposal already waiting can still be approved', () => {
    const w = world()
    const week = { ...planRow.parse({ id: id(90) }).week, fri: id(1) }
    // Stored by a server from before editPlan, so not through proposeChange.
    w.store.write(
      'proposals',
      proposalRow.parse({
        ...proposal(10, [{ name: 'updatePlan', args: { id: id(90), patch: { week } } }]),
        createdAt: NOW,
      }),
    )
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    expect(w.store.list('plan')[0]).toMatchObject({ week })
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

  it('refuses to approve once the data it was written for has changed', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('createRoutine', { id: id(2), name: 'Push', note: null })
    w.run('proposeChange', proposal(10, [rename]))
    // Another field, or another routine, is none of its business.
    w.run('updateRoutine', { id: id(1), patch: { note: 'Go slow' } })
    w.run('updateRoutine', { id: id(2), patch: { name: 'Push A' } })
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    w.run('proposeChange', proposal(11, [rename]))
    w.run('updateRoutine', { id: id(1), patch: { name: 'Leg day' } })
    const approve = () => w.run('decideProposal', { id: id(11), decision: 'approve' })
    expect(approve).toThrow(/changed after this was written/)
    expect(w.store.list('routines').find((r) => r.id === id(1))?.name).toBe('Leg day')
    w.run('decideProposal', { id: id(11), decision: 'decline' })
  })

  it('refuses to delete a routine that gained an exercise since', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [{ name: 'deleteRoutine', args: { id: id(1) } }]))
    w.run('addRoutineItem', {
      id: id(3),
      routineId: id(1),
      position: 0,
      exerciseId: 'Barbell_Squat',
      targetSets: 3,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: null,
      progression: { kind: 'none' },
      note: null,
    })
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow(/changed/)
  })

  it('compares only the plan days it changes, and the day a weigh-in is for', () => {
    const w = world()
    const edit = (date: string) => ({
      name: 'editPlan',
      args: { id: id(90), patch: { overrides: { [date]: 'rest' } } },
    })
    const weigh = (value: number) => ({
      id: id(5),
      day: '2026-12-09',
      load: { value, unit: 'kg' },
      measuredAt: NOW,
      source: 'manual',
    })
    w.run('proposeChange', proposal(10, [edit('2026-12-11')]))
    w.run('editPlan', edit('2026-12-12').args)
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    w.run('proposeChange', proposal(11, [{ name: 'setWeighIn', args: weigh(80) }]))
    w.run('setWeighIn', weigh(82))
    expect(() => w.run('decideProposal', { id: id(11), decision: 'approve' })).toThrow(/changed/)
  })

  it('applies changes that build on each other, compared with the data before them all', () => {
    const w = world()
    w.run('createRoutine', routine)
    const again = { name: 'updateRoutine', args: { id: id(1), patch: { name: 'Legs B' } } }
    w.run('proposeChange', proposal(10, [rename, again]))
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    expect(w.store.list('routines').find((r) => r.id === id(1))?.name).toBe('Legs B')
  })

  it('expires after 14 days, but can still be declined', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    w.run('proposeChange', proposal(11, [rename]))
    w.later(14)
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    w.later(14.1)
    expect(() => w.run('decideProposal', { id: id(11), decision: 'approve' })).toThrow(/14 days/)
    w.run('decideProposal', { id: id(11), decision: 'decline' })
  })

  it('never keeps heart-rate data in what it compares', () => {
    const w = world()
    const run = {
      id: id(7),
      source: 'manual',
      sport: 'run',
      startedAt: '2026-12-08T10:00:00Z',
      endedAt: '2026-12-08T11:00:00Z',
      durationS: 3600,
      avgHr: 151,
      intensitySource: 'whoop',
    }
    w.run('logCardioSession', run)
    w.run('proposeChange', proposal(10, [{ name: 'deleteCardioSession', args: { id: id(7) } }]))
    expect(w.proposals()[0]?.before?.[0]).toMatchObject({ sport: 'run' })
    expect(JSON.stringify(w.proposals())).not.toMatch(/avgHr|151/)
    // Not even when the change names the field, which would read it back to the author.
    const patch = { rpe: 5, avgHr: null }
    const probe = { name: 'updateCardioSession', args: { id: id(7), patch } }
    try {
      w.run('proposeChange', proposal(11, [probe]))
    } catch {
      return // Refused outright is as good.
    }
    expect(JSON.stringify(w.proposals().map((p) => p.before))).not.toMatch(/avgHr|151/)
  })
})
