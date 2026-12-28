import { exerciseById, type RoutineItem, type Workout } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { startFromRoutine, workoutOf, workoutsOf } from '../train/session-model.ts'
import { BENCH, history, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import {
  canSave,
  type ItemContext,
  isEdited,
  itemErrors,
  itemTargets,
  openDraft,
  reduceItem,
  ruleOptions,
  saveItem,
} from './item-model.ts'
import { routineOf } from './plan-model.ts'

const exercise = (id: string) => {
  const found = exerciseById(id)
  if (found === undefined) throw new Error(id)
  return found
}
const ctx = (id = BENCH, workouts: Workout[] = []): ItemContext => ({
  exercise: exercise(id),
  unit: 'kg',
  workouts,
})

function item(over: Partial<RoutineItem> = {}): RoutineItem {
  return {
    id: newId(),
    exerciseId: BENCH,
    targetSets: 3,
    reps: { min: 8, max: 12 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'double', step: { value: 2.5, unit: 'kg' }, deload: null },
    note: null,
    group: null,
    intensifier: null,
    stationId: null,
    pyramid: null,
    ...over,
  }
}

describe('item sheet model (P1, P2)', () => {
  it('rule picker hides triple for unloaded bodyweight but keeps an existing triple', () => {
    const pushups = ctx('Pushups')
    expect(ruleOptions(openDraft(item({ exerciseId: 'Pushups' })), pushups)).not.toContain('triple')
    const onTriple = item({
      exerciseId: 'Pushups',
      progression: { kind: 'triple', step: { value: 2.5, unit: 'kg' }, deload: null, maxSets: 5 },
    })
    expect(ruleOptions(openDraft(onTriple), pushups)).toContain('triple')
    expect(ruleOptions(openDraft(item()), ctx())).toContain('triple')
  })

  it('rule picker offers triple for a bodyweight exercise logged with load', () => {
    const { engine } = onDb()
    history(engine, null, [{ exerciseId: 'Pushups', kg: 10, reps: 8 }])
    const weighted = ctx('Pushups', workoutsOf(engine.view()))
    expect(ruleOptions(openDraft(item({ exerciseId: 'Pushups' })), weighted)).toContain('triple')
    const { engine: bare } = onDb()
    history(bare, null, [{ exerciseId: 'Pushups', kg: 0, reps: 8 }])
    const unloaded = ctx('Pushups', workoutsOf(bare.view()))
    expect(ruleOptions(openDraft(item({ exerciseId: 'Pushups' })), unloaded)).not.toContain(
      'triple',
    )
  })

  it('picking triple writes the default ceiling min(10, sets + 2)', () => {
    const picked = reduceItem(openDraft(item()), { type: 'rule', kind: 'triple' }, ctx())
    expect(picked.item.progression).toMatchObject({ kind: 'triple', maxSets: 5 })
    const nine = reduceItem(
      openDraft(item({ targetSets: 9 })),
      { type: 'rule', kind: 'triple' },
      ctx(),
    )
    expect(nine.item.progression).toMatchObject({ maxSets: 10 })
    // More base sets moves the ceiling up so it stays above them.
    const more = reduceItem(picked, { type: 'sets', delta: 3 }, ctx())
    expect(more.item.targetSets).toBe(6)
    expect(more.item.progression).toMatchObject({ maxSets: 8 })
    expect(canSave(more)).toBe(true)
  })

  it('picking greyskull sets the amrap last set and default deload', () => {
    const picked = reduceItem(openDraft(item()), { type: 'rule', kind: 'greyskull' }, ctx())
    expect(picked.item.progression).toEqual({
      kind: 'greyskull',
      step: { value: 2.5, unit: 'kg' },
      deload: { afterMisses: 1, factor: 0.9 },
    })
    expect(itemTargets(picked.item, exercise(BENCH), [])).toEqual({
      text: '8 · 8 · max',
      spoken: '8, 8, as many as possible',
    })
    expect(picked.item.reps).toEqual(item().reps)
  })

  it('save is disabled with an invalid step', () => {
    const draft = openDraft(item())
    expect(canSave(draft)).toBe(true)
    for (const text of ['0', '-1', 'abc', '']) {
      const bad = reduceItem(draft, { type: 'step', text }, ctx())
      expect(itemErrors(bad).step).toBe('Enter a step above 0.')
      expect(canSave(bad)).toBe(false)
    }
    const good = reduceItem(draft, { type: 'step', text: '1.25' }, ctx())
    expect(good.item.progression).toMatchObject({ step: { value: 1.25, unit: 'kg' } })
    expect(canSave(good)).toBe(true)
  })

  it('reps keep min at least 1 and max at least min; sets stay 1 to 10', () => {
    let d = openDraft(item({ targetSets: 1, reps: { min: 1, max: 1 } }))
    d = reduceItem(d, { type: 'sets', delta: -1 }, ctx())
    d = reduceItem(d, { type: 'repsMin', delta: -1 }, ctx())
    expect([d.item.targetSets, d.item.reps]).toEqual([1, { min: 1, max: 1 }])
    d = reduceItem(d, { type: 'repsMin', delta: 3 }, ctx())
    expect(d.item.reps).toEqual({ min: 4, max: 4 })
    d = reduceItem(d, { type: 'repsMax', delta: -1 }, ctx())
    expect(d.item.reps).toEqual({ min: 4, max: 4 })
  })

  it('pyramid toggle round trip leaves an unchanged item unchanged', () => {
    const original = item()
    const on = reduceItem(openDraft(original), { type: 'pyramid', on: true }, ctx())
    expect(on.item.pyramid).toHaveLength(3)
    expect(on.item.progression).toEqual({ kind: 'none' })
    expect(ruleOptions(on, ctx())).toEqual([])
    const off = reduceItem(on, { type: 'pyramid', on: false }, ctx())
    expect(off.item).toEqual(original)
  })

  it('pyramid presets, per-set targets and the label', () => {
    let d = reduceItem(openDraft(item()), { type: 'pyramid', on: true }, ctx())
    d = reduceItem(d, { type: 'preset', id: 'ascendingBackOff' }, ctx())
    expect(itemTargets(d.item, exercise(BENCH), []).text).toBe('12 · 10 · 8 · max')
    d = reduceItem(d, { type: 'pyramidReps', index: 3, reps: 6 }, ctx())
    d = reduceItem(d, { type: 'pyramidAdd' }, ctx())
    expect(d.item.pyramid?.map((s) => s.reps)).toEqual([12, 10, 8, 6, 6])
    expect(d.item.targetSets).toBe(5)
    d = reduceItem(d, { type: 'pyramidRemove', index: 0 }, ctx())
    expect(d.item.pyramid?.map((s) => s.reps)).toEqual([10, 8, 6, 6])
    expect(d.item.targetSets).toBe(4)
    expect(canSave(d)).toBe(true)
  })

  it('saving an unchanged pyramid writes no mutation', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const stored = routineOf(engine.view(), routineId)?.items[0]
    if (stored === undefined) throw new Error('no item')
    let d = reduceItem(openDraft(stored), { type: 'pyramid', on: true }, ctx(SQUAT))
    expect(saveItem(engine, stored, d).status).toBe('saved')
    const saved = routineOf(engine.view(), routineId)?.items[0]
    if (saved === undefined) throw new Error('no item')
    expect(saved.pyramid).toHaveLength(2)
    const before = engine.pending().length
    d = openDraft(saved)
    expect(saveItem(engine, saved, d)).toEqual({ status: 'unchanged' })
    expect(engine.pending().length).toBe(before)
  })

  it('saving writes only the changed fields', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const stored = routineOf(engine.view(), routineId)?.items[0]
    if (stored === undefined) throw new Error('no item')
    const d = reduceItem(openDraft(stored), { type: 'rir', value: 2 }, ctx(SQUAT))
    expect(saveItem(engine, stored, d).status).toBe('saved')
    const last = engine.pending().at(-1)
    expect(last?.name).toBe('updateRoutineItem')
    expect(last?.args).toEqual({ id: stored.id, patch: { targetRir: 2 } })
  })

  it("turning a Greyskull item's deload back on restores Greyskull's own default", () => {
    let d = reduceItem(openDraft(item()), { type: 'rule', kind: 'greyskull' }, ctx())
    d = reduceItem(d, { type: 'deload', on: false }, ctx())
    expect(d.item.progression).toMatchObject({ kind: 'greyskull', deload: null })
    d = reduceItem(d, { type: 'deload', on: true }, ctx())
    expect(d.item.progression).toMatchObject({ deload: { afterMisses: 1, factor: 0.9 } })
  })

  it('deload switch, intensifier and note', () => {
    let d = openDraft(item())
    d = reduceItem(d, { type: 'deload', on: true }, ctx())
    expect(d.item.progression).toMatchObject({ deload: { afterMisses: 2, factor: 0.9 } })
    d = reduceItem(d, { type: 'deload', on: false }, ctx())
    expect(d.item.progression).toMatchObject({ deload: null })
    d = reduceItem(d, { type: 'intensifier', kind: 'drop' }, ctx())
    expect(d.item.intensifier).toEqual({ kind: 'drop', count: 1, percent: 20 })
    d = reduceItem(d, { type: 'intensifier', kind: 'none' }, ctx())
    expect(d.item.intensifier).toBeNull()
    // A new rest-pause rests the settings burst rest (D4), else the register's 15 s.
    d = reduceItem(d, { type: 'intensifier', kind: 'restPause' }, ctx())
    expect(d.item.intensifier).toMatchObject({ kind: 'restPause', restSeconds: 15 })
    d = reduceItem(d, { type: 'intensifier', kind: 'none' }, ctx())
    d = reduceItem(
      d,
      { type: 'intensifier', kind: 'restPause' },
      { ...ctx(), burstRestSeconds: 25 },
    )
    expect(d.item.intensifier).toMatchObject({ kind: 'restPause', restSeconds: 25 })
    d = reduceItem(d, { type: 'intensifier', kind: 'none' }, ctx())
    d = reduceItem(d, { type: 'note', text: '  slow down ' }, ctx())
    expect(d.item.note).toBe('slow down')
    d = reduceItem(d, { type: 'note', text: '   ' }, ctx())
    expect(d.item.note).toBeNull()
  })

  it('a pyramid set planned load is edited in the user unit, saved, and opens the session', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const stored = routineOf(engine.view(), routineId)?.items[0]
    if (stored === undefined) throw new Error('no item')
    let d = reduceItem(openDraft(stored), { type: 'pyramid', on: true }, ctx(SQUAT))
    d = reduceItem(d, { type: 'pyramidLoad', index: 1, text: '60' }, ctx(SQUAT))
    expect(d.item.pyramid?.map((s) => s.load)).toEqual([null, { value: 60, unit: 'kg' }])
    const bad = reduceItem(d, { type: 'pyramidLoad', index: 0, text: 'x' }, ctx(SQUAT))
    expect(itemErrors(bad).load).toBe('Enter a weight of 0 or more, or leave it empty.')
    expect(canSave(bad)).toBe(false)
    const cleared = reduceItem(bad, { type: 'pyramidLoad', index: 0, text: ' ' }, ctx(SQUAT))
    expect(canSave(cleared)).toBe(true)
    expect(saveItem(engine, stored, cleared).status).toBe('saved')
    expect(routineOf(engine.view(), routineId)?.items[0]?.pyramid?.[1]?.load).toEqual({
      value: 60,
      unit: 'kg',
    })
    const workoutId = startFromRoutine(engine, routineId, {
      now: () => '2026-12-05T18:30:00.000+01:00',
      newId,
    })
    expect(workoutOf(engine.view(), workoutId)?.sets.map((s) => s.load)).toEqual([
      null,
      { value: 60, unit: 'kg' },
    ])
  })

  it('a preset with the same set count clears typed weights and their errors', () => {
    let d = reduceItem(
      openDraft(item({ targetSets: 4 }), 'kg'),
      { type: 'pyramid', on: true },
      ctx(),
    )
    d = reduceItem(d, { type: 'pyramidLoad', index: 0, text: '60' }, ctx())
    d = reduceItem(d, { type: 'pyramidLoad', index: 1, text: 'x' }, ctx())
    expect(canSave(d)).toBe(false)
    d = reduceItem(d, { type: 'preset', id: 'ascending' }, ctx())
    expect(d.loadTexts).toEqual(['', '', '', ''])
    expect(d.item.pyramid?.map((s) => s.load)).toEqual([null, null, null, null])
    expect(itemErrors(d)).toEqual({})
    expect(canSave(d)).toBe(true)
  })

  it('adding and removing pyramid sets keeps typed weights and errors aligned', () => {
    let d = reduceItem(openDraft(item(), 'kg'), { type: 'pyramid', on: true }, ctx())
    d = reduceItem(d, { type: 'pyramidLoad', index: 0, text: 'x' }, ctx())
    d = reduceItem(d, { type: 'pyramidLoad', index: 2, text: '50' }, ctx())
    d = reduceItem(d, { type: 'pyramidAdd' }, ctx())
    expect(d.loadTexts).toEqual(['x', '', '50', '50'])
    expect(d.item.pyramid?.map((s) => s.load?.value ?? null)).toEqual([null, null, 50, 50])
    expect(itemErrors(d).load).toBeDefined()
    d = reduceItem(d, { type: 'pyramidRemove', index: 0 }, ctx())
    expect(d.loadTexts).toEqual(['', '50', '50'])
    expect(itemErrors(d)).toEqual({})
    d = reduceItem(d, { type: 'pyramidLoad', index: 1, text: 'y' }, ctx())
    d = reduceItem(d, { type: 'pyramidRemove', index: 2 }, ctx())
    expect(d.loadTexts).toEqual(['', 'y'])
    expect(canSave(d)).toBe(false)
  })

  it('a stored planned load opens as text in the user unit', () => {
    const stored = item({
      targetSets: 2,
      progression: { kind: 'none' },
      pyramid: [
        { reps: 10, load: { value: 100, unit: 'lb' }, restSeconds: null },
        { reps: 8, load: null, restSeconds: null },
      ],
    })
    expect(openDraft(stored, 'lb').loadTexts).toEqual(['100', ''])
    expect(openDraft(stored, 'kg').loadTexts).toEqual(['45.4', ''])
  })

  it('is edited only while something typed or changed would be lost', () => {
    const stored = item()
    const opened = openDraft(stored, 'kg')
    expect(isEdited(stored, opened, 'kg')).toBe(false)
    const more = reduceItem(opened, { type: 'repsMax', delta: 1 }, ctx())
    expect(isEdited(stored, more, 'kg')).toBe(true)
    const back = reduceItem(more, { type: 'repsMax', delta: -1 }, ctx())
    expect(isEdited(stored, back, 'kg')).toBe(false)
    // The same number written another way is no change; half-typed text is.
    const same = reduceItem(opened, { type: 'step', text: '2.50' }, ctx())
    expect(isEdited(stored, same, 'kg')).toBe(false)
    const cleared = reduceItem(opened, { type: 'step', text: '' }, ctx())
    expect(isEdited(stored, cleared, 'kg')).toBe(true)
  })

  it('a row that was already invalid is not an edit', () => {
    const stored = item({ targetSets: 0 })
    expect(canSave(openDraft(stored, 'kg'))).toBe(false)
    expect(isEdited(stored, openDraft(stored, 'kg'), 'kg')).toBe(false)
  })

  it('a change synced in while the editor is open is not undone by Save', () => {
    const { engine } = onDb()
    const { routineId, itemIds } = routine(engine, [{ exerciseId: BENCH, sets: 3 }])
    const read = () => routineOf(engine.view(), routineId)?.items[0] as RoutineItem
    const opened = read()
    const draft = reduceItem(openDraft(opened, 'kg'), { type: 'rest', value: 90 }, ctx())
    engine.mutate('updateRoutineItem', { id: itemIds[0], patch: { targetSets: 5 } })
    expect(saveItem(engine, opened, draft)).toEqual({ status: 'saved' })
    expect(read()).toMatchObject({ targetSets: 5, restSeconds: 90 })
  })
})
