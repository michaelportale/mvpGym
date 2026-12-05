import { describe, expect, it } from 'vitest'
import type { Exercise, LoadKind, Muscle } from './exercise.ts'
import { stubRegister } from './testing/register.ts'
import type { Unit } from './units.ts'
import { warmupPromptFor, warmupRamp } from './warmup.ts'
import type { Load, SetLog } from './workout.ts'

const L = (value: number, unit: Unit = 'kg'): Load => ({ value, unit })

describe('warmupRamp', () => {
  it('two sets of 6 at 40% and 80%, rounded down to the step', () => {
    expect(warmupRamp(L(73), { step: 2.5, bar: null })).toEqual([
      { load: L(27.5), reps: 6 },
      { load: L(57.5), reps: 6 },
    ])
  })

  it('80 lb dumbbells on a 5 lb step gives 30 and 60', () => {
    expect(warmupRamp(L(80, 'lb'), { step: 5, bar: null })).toEqual([
      { load: L(30, 'lb'), reps: 6 },
      { load: L(60, 'lb'), reps: 6 },
    ])
  })

  it('a percentage under the bar is raised to the bar and nothing exceeds the work load', () => {
    expect(warmupRamp(L(80, 'lb'), { step: 5, bar: 45 })).toEqual([
      { load: L(45, 'lb'), reps: 6 },
      { load: L(60, 'lb'), reps: 6 },
    ])
    for (const set of warmupRamp(L(47.5, 'lb'), { step: 5, bar: 45 })) {
      expect(set.load.value).toBeGreaterThanOrEqual(45)
      expect(set.load.value).toBeLessThanOrEqual(47.5)
    }
  })

  it('work at or under the bar gives no ramp', () => {
    expect(warmupRamp(L(20), { step: 2.5, bar: 20 })).toEqual([])
    expect(warmupRamp(L(15), { step: 2.5, bar: 20 })).toEqual([])
  })

  it('no working load gives no ramp', () => {
    expect(warmupRamp(null, { step: 2.5, bar: null })).toEqual([])
    expect(warmupRamp(L(0), { step: 2.5, bar: null })).toEqual([])
  })

  it('kg and lb round on their own steps', () => {
    expect(warmupRamp(L(100), { step: 2.5, bar: 20 }).map((s) => s.load)).toEqual([L(40), L(80)])
    expect(warmupRamp(L(100, 'lb'), { step: 5, bar: 45 }).map((s) => s.load)).toEqual([
      L(45, 'lb'),
      L(80, 'lb'),
    ])
    expect(warmupRamp(L(62, 'lb'), { step: 5, bar: null }).map((s) => s.load)).toEqual([
      L(20, 'lb'),
      L(45, 'lb'),
    ])
  })

  it('drops a warm-up that rounds down to nothing', () => {
    expect(warmupRamp(L(10, 'lb'), { step: 5, bar: null })).toEqual([{ load: L(5, 'lb'), reps: 6 }])
  })

  it('rejects a bad step', () => {
    expect(() => warmupRamp(L(50), { step: 0, bar: null })).toThrow(RangeError)
  })

  it('reads its numbers from the register', () => {
    const register = stubRegister('warmup-loads', 'firstPercent', 50)
    expect(warmupRamp(L(100), { step: 2.5, bar: null, register })[0]).toEqual({
      load: L(50),
      reps: 6,
    })
  })
})

const ex = (
  id: string,
  primary: Muscle[],
  equipment: Exercise['equipment'] = 'barbell',
  loadKind: LoadKind = 'external',
): Exercise => ({
  id,
  name: id,
  equipment,
  primary,
  secondary: [],
  mechanic: null,
  loadKind,
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
})

const EXERCISES = new Map<string, Exercise>([
  ['bench', ex('bench', ['chest'])],
  ['fly', ex('fly', ['chest'], 'dumbbell')],
  ['row', ex('row', ['middle_back'])],
  ['plank', ex('plank', [], 'bodyweight', 'bodyweight')],
  ['assisted-pullup', ex('assisted-pullup', ['lats'], 'machine', 'assisted')],
  ['dip', ex('dip', ['triceps'], 'bodyweight', 'bodyweight')],
  ['curl', ex('curl', ['biceps'], 'cable')],
])
const lookup = (id: string) => EXERCISES.get(id)

let n = 0
const set = (exerciseId: string, load: Load | null, over: Partial<SetLog> = {}): SetLog => ({
  id: `s${n++}`,
  exerciseId,
  kind: 'working',
  load,
  reps: 5,
  rir: null,
  completedAt: null,
  ...over,
})

describe('warmupPromptFor', () => {
  it('first exercise for a group is prompted, a later one for the same group is not, a new group is', () => {
    const sets = [set('bench', L(100)), set('fly', L(20)), set('row', L(80))]
    expect(warmupPromptFor(sets, 'bench', lookup)).toEqual([
      { load: L(40), reps: 6 },
      { load: L(80), reps: 6 },
    ])
    expect(warmupPromptFor(sets, 'fly', lookup)).toBeNull()
    // Back group uses the larger 5 kg step: 32 -> 30, 64 -> 60.
    expect(warmupPromptFor(sets, 'row', lookup)).toEqual([
      { load: L(30), reps: 6 },
      { load: L(60), reps: 6 },
    ])
  })

  it('no primary muscle: not prompted and does not consume a group', () => {
    const sets = [set('plank', L(10)), set('bench', L(100))]
    expect(warmupPromptFor(sets, 'plank', lookup)).toBeNull()
    expect(warmupPromptFor(sets, 'bench', lookup)).not.toBeNull()
  })

  it('assisted, unloaded bodyweight and zero-load exercises get no prompt', () => {
    expect(warmupPromptFor([set('assisted-pullup', L(30))], 'assisted-pullup', lookup)).toBeNull()
    expect(warmupPromptFor([set('dip', null)], 'dip', lookup)).toBeNull()
    expect(warmupPromptFor([set('curl', L(0))], 'curl', lookup)).toBeNull()
    expect(warmupPromptFor([set('bench', L(20))], 'bench', lookup)).toBeNull()
    expect(warmupPromptFor([set('ghost', L(50))], 'ghost', lookup)).toBeNull()
  })

  it('a draft load on the first working set drives the ramp', () => {
    const first = set('bench', null)
    const sets = [first, set('bench', L(100))]
    expect(warmupPromptFor(sets, 'bench', lookup)).toBeNull()
    const drafts = new Map([[first.id, L(60)]])
    expect(warmupPromptFor(sets, 'bench', lookup, drafts)).toEqual([
      { load: L(22.5), reps: 6 },
      { load: L(47.5), reps: 6 },
    ])
  })

  it('prompt hides once a warm-up row exists or a working set is done', () => {
    const warm = [set('bench', L(40), { kind: 'warmup' }), set('bench', L(100))]
    expect(warmupPromptFor(warm, 'bench', lookup)).toBeNull()
    const done = [
      set('bench', L(100), { completedAt: '2026-12-01T10:00:00Z' }),
      set('bench', L(100)),
    ]
    expect(warmupPromptFor(done, 'bench', lookup)).toBeNull()
  })

  it('a bar weight from synced settings is the barbell floor (D4)', () => {
    const sets = [set('bench', L(60))]
    // 40% of 60 = 24 rounds to 22.5, raised to the 25 kg bar; 80% = 47.5.
    expect(warmupPromptFor(sets, 'bench', lookup, undefined, null, undefined, L(25))).toEqual([
      { load: L(25), reps: 6 },
      { load: L(47.5), reps: 6 },
    ])
    // A bar in the other unit is converted and rounded up to the step: 45 lb is 22.5 kg here.
    expect(
      warmupPromptFor(
        [set('bench', L(20))],
        'bench',
        lookup,
        undefined,
        null,
        undefined,
        L(45, 'lb'),
      ),
    ).toBeNull()
    expect(
      warmupPromptFor(
        [set('bench', L(50))],
        'bench',
        lookup,
        undefined,
        null,
        undefined,
        L(45, 'lb'),
      ),
    ).toEqual([
      { load: L(22.5), reps: 6 },
      { load: L(40), reps: 6 },
    ])
    // Rounded up, never down: a 45 lb bar (20.4 kg) is never floored to 20 kg.
    expect(
      warmupPromptFor(
        [set('bench', L(22.5))],
        'bench',
        lookup,
        undefined,
        null,
        undefined,
        L(45, 'lb'),
      ),
    ).toBeNull()
    // Dumbbells have no bar floor whatever the setting.
    expect(
      warmupPromptFor([set('fly', L(20))], 'fly', lookup, undefined, null, undefined, L(25)),
    ).toEqual([
      { load: L(7.5), reps: 6 },
      { load: L(15), reps: 6 },
    ])
  })

  it('a routine item step in the same unit wins over the default', () => {
    expect(warmupPromptFor([set('bench', L(100))], 'bench', lookup, undefined, L(5))).toEqual([
      { load: L(40), reps: 6 },
      { load: L(80), reps: 6 },
    ])
    expect(warmupPromptFor([set('bench', L(73))], 'bench', lookup, undefined, L(5))).toEqual([
      { load: L(25), reps: 6 },
      { load: L(55), reps: 6 },
    ])
  })
})
