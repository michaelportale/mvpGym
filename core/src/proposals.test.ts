import { describe, expect, it } from 'vitest'
import {
  applyUndoable,
  createMemoryStore,
  createTrainingTx,
  InvalidMutationError,
  planRow,
  previewChanges,
  proposalBlocked,
  proposalRow,
  type RowBackend,
  type TrainingTable,
  trainingMutations,
} from './index.ts'

const id = (n: number) => `018f693a-db81-7f20-b82c-${String(n).padStart(12, '0')}`
const NOW = '2026-12-09T10:00:00.000Z'

const rowReader = (store: RowBackend) => ({
  read(table: TrainingTable, rowId: string) {
    const found = store.get(table, rowId)
    return found === undefined || found.deletedAt !== null ? undefined : found.row
  },
  list: (table: TrainingTable) => store.list(table),
})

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
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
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

  it('applies changes that build on each other, compared with the data before them all', () => {
    const w = world()
    w.run('createRoutine', routine)
    const again = { name: 'updateRoutine', args: { id: id(1), patch: { name: 'Legs B' } } }
    w.run('proposeChange', proposal(10, [rename, again]))
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    expect(w.store.list('routines').find((r) => r.id === id(1))?.name).toBe('Legs B')
  })

  it('expires after 14 days, with one more for an approval made offline', () => {
    const w = world()
    w.run('createRoutine', routine)
    for (const n of [10, 11]) w.run('proposeChange', proposal(n, [rename]))
    const [first] = w.proposals()
    if (first === undefined) throw new Error('no proposal')
    const at = (days: number) => {
      const now = new Date(Date.parse(NOW) + days * 86_400_000).toISOString()
      return proposalBlocked(rowReader(w.store), first, now)?.reason
    }
    expect([at(14), at(14.1)]).toEqual([undefined, 'expired'])
    w.later(14.9)
    w.run('decideProposal', { id: id(10), decision: 'approve' })
    w.run('updateRoutine', { id: id(1), patch: { name: 'Legs' } })
    w.later(15.1)
    expect(() => w.run('decideProposal', { id: id(11), decision: 'approve' })).toThrow(/14 days/)
    w.run('decideProposal', { id: id(11), decision: 'decline' })
  })

  it('stores a short fingerprint, whatever it is compared with', () => {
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
    const remove = proposal(10, [{ name: 'deleteCardioSession', args: { id: id(7) } }])
    w.run('proposeChange', remove)
    const fingerprint = w.proposals()[0]?.fingerprint
    // Heart-rate data is no part of it: a token may read a proposal, but never that.
    w.run('updateCardioSession', { id: id(7), patch: { avgHr: 160 } })
    w.run('proposeChange', { ...remove, id: id(11) })
    expect(w.proposals().map((p) => p.fingerprint)).toEqual([fingerprint, fingerprint])
    const text = { id: id(70), name: 'E', equipment: 'barbell', primary: [], secondary: [] }
    const long = { mechanic: null, loadKind: 'external', perSide: false, images: [] }
    w.run('createExercise', { ...text, ...long, instructions: ['x'.repeat(50_000)] })
    const clear = { name: 'updateExercise', args: { id: id(70), patch: { instructions: [] } } }
    w.run('proposeChange', proposal(12, Array(20).fill(clear)))
    expect(JSON.stringify(w.proposals().at(-1)).length).toBeLessThan(4_000)
  })
})

describe('what makes a waiting proposal out of date', () => {
  type Step = readonly [name: string, args: unknown]
  const DAY = '2026-12-08'
  const legs: Step = ['createRoutine', routine]
  const item = (n: number, position: number, exerciseId = 'Barbell_Squat') => ({
    id: id(n),
    routineId: id(1),
    position,
    exerciseId,
    targetSets: 3,
    reps: { min: 5, max: 5 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'none' },
    note: null,
  })
  const squat: Step = ['addRoutineItem', item(3, 0)]
  const workout: Step = [
    'startWorkout',
    { id: id(20), routineId: null, startedAt: NOW, endedAt: null, name: null, note: null },
  ]
  const set = (n: number, position: number): Step => [
    'logSet',
    {
      id: id(n),
      workoutId: id(20),
      position,
      exerciseId: 'Barbell_Squat',
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: NOW,
    },
  ]
  const weighIn = (n: number, value: number): Step => [
    'setWeighIn',
    { id: id(n), day: DAY, load: { value, unit: 'kg' }, measuredAt: NOW, source: 'manual' },
  ]
  const measured = (n: number, values: object): Step => [
    'setMeasurement',
    { id: id(n), day: DAY, unit: 'cm', values },
  ]
  const totals = { kcal: 2000, proteinG: 100, carbsG: 1, fatG: 1, fiberG: 1 }
  const eaten = (n: number, kcal = 2000): Step => [
    'setNutritionDay',
    { id: id(n), day: DAY, totals: { ...totals, kcal }, dayType: null, note: null },
  ]
  const creatine: Step = ['createSupplement', { id: id(30), name: 'Creatine' }]
  const zinc: Step = ['createSupplement', { id: id(31), name: 'Zinc' }]
  const tick = (supplement: number): Step => [
    'setSupplementTick',
    { id: id(32), day: DAY, supplementId: id(supplement), taken: true },
  ]
  const station = (n: number): Step => [
    'createStation',
    {
      id: id(n),
      name: `S${n}`,
      equipment: 'machine',
      exerciseIds: [],
      loadConvention: 'total',
      gymId: id(40),
    },
  ]
  const gym: Step = ['createGym', { id: id(40), name: 'Home' }]
  const race = (n: number, kind: string, primary: boolean): Step => [
    'createGoal',
    { id: id(n), kind, primary, eventDate: '2027-06-01' },
  ]
  const plan = (patch: object): Step => ['editPlan', { id: id(90), patch }]
  const settings = (patch: object): Step => ['updateSettings', { id: id(91), patch }]
  const target = (dayType: string, value: number): Step => [
    'setNutritionTarget',
    { id: id(91), dayType, field: 'proteinG', value },
  ]
  const own: Step = [
    'createExercise',
    {
      id: id(70),
      name: 'E',
      equipment: 'barbell',
      primary: [],
      secondary: [],
      mechanic: null,
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
    },
  ]
  const shout = id(1).toUpperCase()
  const of = (name: string, args: unknown): Step => [name, args]
  const patch = (name: string, n: number, fields: object) => of(name, { id: id(n), patch: fields })

  /** What was there, the proposed change, and what the owner did before answering. */
  const cases: [string, Step[], Step, Step[], 'refused' | 'approved'][] = [
    [
      'id in capitals',
      [legs],
      of('updateRoutine', { id: shout, patch: { name: 'X' } }),
      [patch('updateRoutine', 1, { name: 'Mine' })],
      'refused',
    ],
    ['routine gained an exercise', [legs], of('deleteRoutine', { id: shout }), [squat], 'refused'],
    [
      'exercise of a routine edited',
      [legs, squat],
      of('deleteRoutine', { id: id(1) }),
      [patch('updateRoutineItem', 3, { targetSets: 5 })],
      'refused',
    ],
    [
      'set of a workout corrected',
      [workout, set(21, 0)],
      of('deleteWorkout', { id: id(20) }),
      [patch('updateSet', 21, { reps: 12 })],
      'refused',
    ],
    [
      'another set logged',
      [workout, set(21, 0)],
      patch('updateSet', 21, { reps: 6 }),
      [set(22, 1)],
      'approved',
    ],
    [
      'exercise swapped under a target',
      [legs, squat],
      patch('updateRoutineItem', 3, { targetSets: 8 }),
      [patch('updateRoutineItem', 3, { exerciseId: 'Barbell_Curl' })],
      'refused',
    ],
    [
      'another field of the same item',
      [legs, squat],
      patch('updateRoutineItem', 3, { targetSets: 8 }),
      [patch('updateRoutineItem', 3, { note: 'slow' })],
      'approved',
    ],
    [
      'same setting',
      [settings({ restSeconds: 120 })],
      settings({ restSeconds: 90 }),
      [settings({ restSeconds: 60 })],
      'refused',
    ],
    [
      'another setting on a new account',
      [],
      settings({ weekStart: 'sunday' }),
      [settings({ restSeconds: 90 })],
      'approved',
    ],
    [
      'set to what it already was, then changed',
      [],
      settings({ restSeconds: 90 }),
      [settings({ restSeconds: 60 })],
      'refused',
    ],
    [
      'same weekday',
      [legs, plan({ week: { mon: id(1) } })],
      plan({ week: { mon: null } }),
      [['createRoutine', { id: id(2), name: 'Push', note: null }], plan({ week: { mon: id(2) } })],
      'refused',
    ],
    [
      'another weekday',
      [legs],
      plan({ week: { mon: id(1) } }),
      [plan({ week: { tue: id(1) } })],
      'approved',
    ],
    [
      'same date',
      [],
      plan({ overrides: { '2026-12-11': 'rest' } }),
      [legs, plan({ overrides: { '2026-12-11': id(1) } })],
      'refused',
    ],
    [
      'another date',
      [],
      plan({ overrides: { '2026-12-11': 'rest' } }),
      [plan({ overrides: { '2026-12-12': 'rest' } })],
      'approved',
    ],
    ['same day weighed', [], weighIn(5, 80), [weighIn(6, 82)], 'refused'],
    [
      'another measurement that day',
      [measured(5, { waist: 80 })],
      measured(6, { waist: 79 }),
      [measured(7, { hips: 95 })],
      'approved',
    ],
    [
      'first measurement that day',
      [],
      measured(6, { waist: 79 }),
      [measured(7, { hips: 95 })],
      'approved',
    ],
    [
      'same measurement',
      [measured(5, { waist: 80 })],
      measured(6, { waist: 79 }),
      [measured(7, { waist: 78 })],
      'refused',
    ],
    ['supplement ticked beside totals', [creatine], eaten(33), [tick(30)], 'approved'],
    [
      'supplement ticked beside a clearing',
      [creatine, eaten(33)],
      of('clearNutritionDay', { day: DAY }),
      [tick(30)],
      'approved',
    ],
    ['same totals', [eaten(33)], eaten(34, 2100), [eaten(35, 2200)], 'refused'],
    ['another supplement ticked', [creatine, zinc], tick(30), [tick(31)], 'approved'],
    [
      'same nutrition target',
      [target('training', 150)],
      target('training', 160),
      [target('training', 170)],
      'refused',
    ],
    [
      'another nutrition target',
      [target('training', 150)],
      target('training', 160),
      [target('rest', 140)],
      'approved',
    ],
    [
      'station added to a gym',
      [gym, station(41)],
      of('deleteGym', { id: id(40) }),
      [station(42)],
      'refused',
    ],
    [
      'another main goal chosen',
      [],
      race(50, 'half', true),
      [race(51, 'marathon', true)],
      'refused',
    ],
    [
      'another goal that is not the main one',
      [],
      race(50, 'half', true),
      [race(51, 'marathon', false)],
      'approved',
    ],
    [
      'routine reordered',
      [legs, squat, ['addRoutineItem', item(4, 1, 'Barbell_Curl')]],
      patch('updateRoutineItem', 3, { position: 1 }),
      [patch('updateRoutineItem', 3, { position: 5 })],
      'refused',
    ],
    [
      'instructions rewritten',
      [own],
      patch('updateExercise', 70, { instructions: ['a'] }),
      [patch('updateExercise', 70, { instructions: ['mine'] })],
      'refused',
    ],
  ]

  it.each(cases)('%s', (_, setup, [name, args], since, outcome) => {
    const w = world()
    w.store.insert('settings' as never, { id: id(91), displayName: 'T', unit: 'kg' })
    for (const step of setup) w.run(...step)
    w.run('proposeChange', proposal(10, [{ name, args }]))
    for (const step of since) w.run(...step)
    const approve = () => w.run('decideProposal', { id: id(10), decision: 'approve' })
    if (outcome === 'refused') expect(approve).toThrow(/changed after this was written/)
    else expect(approve).not.toThrow()
  })

  it('still compares the other changes when one is refused as it is proposed', () => {
    const w = world()
    w.run(...legs)
    w.run('createGoal', { id: id(60), kind: 'maintain', ratePctPerWeek: 0 })
    const gain = { name: 'createGoal', args: { id: id(61), kind: 'gain', ratePctPerWeek: 0.25 } }
    w.run('proposeChange', proposal(10, [gain, rename]))
    w.run('updateRoutine', { id: id(1), patch: { name: 'Mine' } })
    w.run('deleteGoal', { id: id(60) })
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow(
      /changed after this was written/,
    )
  })

  it('tries every change, also after a refused one', () => {
    const w = world()
    w.run(...legs)
    const taken = { name: 'createRoutine', args: { ...routine, name: 'Other' } }
    const { steps, error } = previewChanges(rowReader(w.store), [taken, rename], NOW)
    expect(error).not.toBeNull()
    expect(steps.map((effects) => effects?.length ?? null)).toEqual([null, 1])
  })

  // Whoever proposes may not read the owner's height, weight or age: how long proposing takes, and
  // how much it stores, must not say whether the owner's limits would refuse the change.
  it('proposes without asking whether the change is safe for this person', () => {
    const w = world()
    const profile = { sex: null, birthYear: 1985, heightCm: 180, maxHr: null }
    const rest = { injuryLast12Months: null, restartingRunning: null }
    w.store.insert('settings' as never, { id: id(91), displayName: 'T', unit: 'kg' })
    w.run(...settings({ profile: { ...profile, ...rest } }))
    w.run(...weighIn(5, 80))
    w.run(...legs)
    const read: string[] = []
    const list = w.store.list.bind(w.store)
    w.store.list = (table) => {
      read.push(table)
      return list(table)
    }
    const lose = { id: id(62), kind: 'lose', ratePctPerWeek: -0.5 }
    const goals = [30, 75].map((value) => ({
      name: 'updateSettings',
      args: settings({ goalWeight: { value, unit: 'kg' } })[1],
    }))
    const tried = [...goals, { name: 'createGoal', args: lose }].map((goal, n) => {
      read.length = 0
      w.run('proposeChange', proposal(10 + n, [goal, rename]))
      return { read: [...read], length: w.proposals().at(-1)?.fingerprint?.length }
    })
    expect(tried[0]).toEqual(tried[1])
    for (const { read: tables } of tried) expect(tables).not.toContain('weigh_ins')
    const unsafe = w.proposals().find((p) => p.id === id(10))
    if (unsafe === undefined) throw new Error('no proposal')
    expect(proposalBlocked(rowReader(w.store), unsafe, NOW)?.reason).toBe('refused')
    expect(() => w.run('decideProposal', { id: id(10), decision: 'approve' })).toThrow(/weight/)
    w.run('decideProposal', { id: id(11), decision: 'approve' })
  })

  it('says why a change would be refused before it is approved', () => {
    const w = world()
    w.run('createRoutine', routine)
    w.run('proposeChange', proposal(10, [rename]))
    w.run('deleteRoutine', { id: id(1) })
    const [waiting] = w.proposals()
    if (waiting === undefined) throw new Error('no proposal')
    expect(proposalBlocked(rowReader(w.store), waiting, NOW)?.reason).toBe('changed')
    // One that never could be applied has nothing to compare with, and is refused for itself.
    w.run('proposeChange', proposal(11, [rename]))
    const never = w.proposals().find((p) => p.id === id(11))
    if (never === undefined) throw new Error('no proposal')
    expect(proposalBlocked(rowReader(w.store), never, NOW)?.reason).toBe('refused')
  })
})
