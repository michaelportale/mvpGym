import { describe, expect, it } from 'vitest'
import {
  addWarmups,
  backgroundSession,
  completeSet,
  editSet,
  sessionView,
  type WriteOpts,
  warmupPrompt,
} from './session-model.ts'
import { editorEntry, initialEditor } from './set-editor-model.ts'
import {
  at,
  BENCH,
  ms,
  newId,
  onDb,
  perSideExercise,
  relaunch,
  routine,
  type Session,
  SQUAT,
  setIds,
  start,
  view,
  withSettings,
} from './train-fixtures.ts'

const opts = (s: Session, time = '18:35:00'): WriteOpts & { confirmed: boolean } => ({
  now: at(time),
  store: s.store,
  confirmed: true,
})

/** A session whose working sets are all at `kg` x 5. */
function session(kg = 100, bar?: { value: number; unit: 'kg' | 'lb' }) {
  let s: Session = onDb()
  const { routineId } = routine(s.engine, [{ exerciseId: BENCH }, { exerciseId: SQUAT }])
  s = withSettings(s, bar ? { bar } : {})
  const workoutId = start(s.engine, routineId)
  for (const id of setIds(s.engine, workoutId))
    s.engine.mutate('updateSet', { id, patch: { load: { value: kg, unit: 'kg' } } })
  return { ...s, workoutId }
}

const firstKey = (s: Session & { workoutId: string }, index = 0) =>
  view(s.engine, s.workoutId).groups[index]?.key as string

describe('warm-up prompt and insert (S7)', () => {
  it('offers the ramp on the first exercise for its group, with the settings bar as floor', () => {
    const s = session(60, { value: 25, unit: 'kg' })
    expect(warmupPrompt(s.engine.view(), s.workoutId, firstKey(s), [])).toEqual([
      { load: { value: 25, unit: 'kg' }, reps: 6 },
      { load: { value: 47.5, unit: 'kg' }, reps: 6 },
    ])
  })

  it('add warm-ups inserts two undone warm-up rows before the first working set', () => {
    const s = session()
    const before = view(s.engine, s.workoutId).groups[0]?.sets.map((set) => set.id) ?? []
    const result = addWarmups(s.engine, s.workoutId, firstKey(s), { newId }, opts(s))
    expect(result.status).toBe('saved')
    const bench = view(s.engine, s.workoutId).groups[0]
    expect(
      bench?.sets.map((set) => [set.kind, set.number, set.load?.value, set.reps, set.done]),
    ).toEqual([
      ['warmup', 1, 40, 6, false],
      ['warmup', 2, 80, 6, false],
      ['working', 1, 100, 5, false],
      ['working', 2, 100, 5, false],
    ])
    expect(bench?.sets.slice(2).map((set) => set.id)).toEqual(before)
    // The current set is the first warm-up, and the prompt is gone.
    expect(view(s.engine, s.workoutId).currentSetId).toBe(bench?.sets[0]?.id)
    expect(warmupPrompt(s.engine.view(), s.workoutId, firstKey(s), [])).toBeNull()
    // A second add finds no prompt and writes nothing.
    expect(addWarmups(s.engine, s.workoutId, firstKey(s), { newId }, opts(s)).status).toBe('none')
  })

  it('completing a warm-up starts no rest, and its load never fills the working sets', () => {
    let s: Session = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH }])
    s = withSettings(s, {})
    const workoutId = start(s.engine, routineId)
    const [a, b] = setIds(s.engine, workoutId) as [string, string]
    // Only the first working set has a load; the second is still empty.
    s.engine.mutate('updateSet', { id: a, patch: { load: { value: 100, unit: 'kg' } } })
    const key = view(s.engine, workoutId).groups[0]?.key as string
    addWarmups(s.engine, workoutId, key, { newId }, opts(s))
    const warm = view(s.engine, workoutId).groups[0]?.sets[0]?.id as string
    const result = completeSet(s.engine, warm, 'as_prescribed', opts(s))
    expect(result).toMatchObject({ status: 'logged', rest: null })
    expect(s.store.rest(workoutId)).toBeNull()
    expect(s.engine.view().read('sets', b)?.load).toBeNull()
  })

  it('a later exercise for the same muscle group is not prompted', () => {
    let s: Session = onDb()
    const { routineId } = routine(s.engine, [
      { exerciseId: BENCH },
      { exerciseId: 'Dumbbell_Bench_Press' },
    ])
    s = withSettings(s, {})
    const workoutId = start(s.engine, routineId)
    for (const id of setIds(s.engine, workoutId))
      s.engine.mutate('updateSet', { id, patch: { load: { value: 30, unit: 'kg' } } })
    const second = view(s.engine, workoutId).groups[1]?.key as string
    expect(warmupPrompt(s.engine.view(), workoutId, second, [])).toBeNull()
  })
})

describe('RIR entry (S9)', () => {
  it('untouched writes nothing, picking writes the value including 0, a clear removes it', () => {
    const s = session()
    const [a, b] = setIds(s.engine, s.workoutId) as [string, string]
    const load = { value: 100, unit: 'kg' as const }
    completeSet(s.engine, a, { load, reps: 5 }, opts(s))
    expect(s.engine.view().read('sets', a)?.rir).toBeNull()
    completeSet(s.engine, b, { load, reps: 5, rir: 0 }, opts(s))
    expect(s.engine.view().read('sets', b)?.rir).toBe(0)
    editSet(s.engine, b, { rir: 3 }, opts(s))
    expect(s.engine.view().read('sets', b)?.rir).toBe(3)
    // An edit that leaves RIR out keeps it.
    editSet(s.engine, b, { reps: 4 }, opts(s))
    expect(s.engine.view().read('sets', b)?.rir).toBe(3)
    editSet(s.engine, b, { rir: null }, opts(s))
    expect(s.engine.view().read('sets', b)?.rir).toBeNull()
  })

  it('no RIR on a warm-up', () => {
    const s = session()
    addWarmups(s.engine, s.workoutId, firstKey(s), { newId }, opts(s))
    const warm = view(s.engine, s.workoutId).groups[0]?.sets[0]
    completeSet(
      s.engine,
      warm?.id as string,
      { load: warm?.load ?? null, reps: 6, rir: 2 },
      opts(s),
    )
    editSet(s.engine, warm?.id as string, { rir: 4 }, opts(s))
    expect(s.engine.view().read('sets', warm?.id as string)?.rir).toBeNull()
  })

  it('per-side: RIR only on the second side', () => {
    let s: Session = onDb()
    const split = perSideExercise(s.engine)
    const { routineId } = routine(s.engine, [{ exerciseId: split, sets: 1 }])
    s = withSettings(s, {})
    const workoutId = start(s.engine, routineId)
    const [left, right] = setIds(s.engine, workoutId) as [string, string]
    const load = { value: 20, unit: 'kg' as const }
    completeSet(s.engine, left, { load, reps: 8, rir: 2 }, opts(s))
    completeSet(s.engine, right, { load, reps: 8, rir: 2 }, opts(s))
    expect(s.engine.view().read('sets', left)?.rir).toBeNull()
    expect(s.engine.view().read('sets', right)?.rir).toBe(2)
  })

  it('RIR survives kill and reopen', () => {
    const s = session()
    const [a] = setIds(s.engine, s.workoutId) as [string]
    completeSet(s.engine, a, { load: { value: 100, unit: 'kg' }, reps: 5, rir: 3 }, opts(s))
    const again = relaunch(s)
    const reopened = sessionView(again.engine.view(), s.workoutId)
    expect(reopened?.groups[0]?.sets[0]).toMatchObject({ id: a, rir: 3, done: true })
  })

  it('a routine target RIR is never logged as observed: as prescribed or saved untouched', () => {
    let s: Session = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH, targetRir: 2 }])
    s = withSettings(s, {})
    const workoutId = start(s.engine, routineId)
    const [a, b] = setIds(s.engine, workoutId) as [string, string]
    expect(s.engine.view().read('sets', a)?.rir).toBeNull()
    s.engine.mutate('updateSet', { id: a, patch: { load: { value: 100, unit: 'kg' } } })
    completeSet(s.engine, a, 'as_prescribed', opts(s))
    expect(s.engine.view().read('sets', a)?.rir).toBeNull()
    // The editor, untouched, on that set: no chip selected, the target only as a hint.
    const set = view(s.engine, workoutId).groups[0]?.sets[0]
    const item = view(s.engine, workoutId).groups[0]?.item ?? null
    const editor = initialEditor(
      { ...(set as NonNullable<typeof set>), targetRir: item?.targetRir },
      'kg',
    )
    expect(editor.rirChip).toBeNull()
    expect(editor.rirTarget).toBe(2)
    editSet(s.engine, a, editorEntry(editor, set as NonNullable<typeof set>, 'kg'), opts(s))
    expect(s.engine.view().read('sets', a)?.rir).toBeNull()
    completeSet(s.engine, b, { load: { value: 100, unit: 'kg' }, reps: 5 }, opts(s))
    expect(s.engine.view().read('sets', b)?.rir).toBeNull()
  })

  it('a picked RIR kept as a draft survives kill and reopen, and is logged with the draft', () => {
    const s = session()
    const [a] = setIds(s.engine, s.workoutId) as [string]
    backgroundSession(
      s.store,
      s.workoutId,
      { setId: a, load: { value: 100, unit: 'kg' }, reps: 5, rir: 1 },
      ms('18:40:00'),
    )
    const again = relaunch(s)
    const set = view(again.engine, s.workoutId, again.store).groups[0]?.sets[0]
    expect(set?.draft).toMatchObject({ rir: 1 })
    const editor = initialEditor(set as NonNullable<typeof set>, 'kg')
    expect(editor.rirChip).toBe(1)
    expect(editorEntry(editor, set as NonNullable<typeof set>, 'kg')).toMatchObject({ rir: 1 })
    completeSet(again.engine, a, 'as_prescribed', { ...opts(again), store: again.store })
    expect(again.engine.view().read('sets', a)?.rir).toBe(1)
  })
})
