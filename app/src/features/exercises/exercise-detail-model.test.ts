import { describe, expect, it } from 'vitest'
import { blankForm, deleteCustom, saveCustom } from '../plan/custom-exercise-model.ts'
import { history, newId, onDb, SQUAT } from '../train/train-fixtures.ts'
import {
  chartValueText,
  exerciseDetail,
  NO_STEPS,
  NOT_IN_LIBRARY,
} from './exercise-detail-model.ts'

describe('exercise detail model (P5)', () => {
  it('detail of a removed custom id returns not-in-library', () => {
    const { engine } = onDb()
    const saved = saveCustom(
      engine,
      { ...blankForm(), name: 'Belt Squat', primary: ['quads'] },
      null,
      {
        newId,
      },
    )
    if (saved.status !== 'saved') throw new Error('not saved')
    expect(exerciseDetail(engine.view(), saved.id, 'kg')).toMatchObject({
      status: 'found',
      own: true,
    })
    expect(deleteCustom(engine, saved.id).status).toBe('saved')
    expect(exerciseDetail(engine.view(), saved.id, 'kg')).toEqual({
      status: 'missing',
      message: NOT_IN_LIBRARY,
    })
    expect(exerciseDetail(engine.view(), 'Never_Existed', 'kg').status).toBe('missing')
    expect(NOT_IN_LIBRARY).toBe("This exercise isn't in your library any more.")
  })

  it('a catalogue exercise lists its tags and numbered steps, and no history when unused', () => {
    const { engine } = onDb()
    const detail = exerciseDetail(engine.view(), SQUAT, 'kg')
    if (detail.status !== 'found') throw new Error('missing')
    expect(detail.own).toBe(false)
    expect(detail.tags).toEqual([
      { label: 'Main', value: 'Quads' },
      { label: 'Also', value: 'Calves, Glutes, Hamstrings, Lower back' },
      { label: 'Equipment', value: 'Barbell' },
      { label: 'Mechanic', value: 'Compound' },
      { label: 'Load', value: 'Weighted' },
    ])
    const curated = exerciseDetail(engine.view(), 'Barbell_Squat', 'kg')
    expect(curated.status === 'found' && curated.tags.at(-1)).toEqual({
      label: 'Role',
      value: 'Squat',
    })
    expect(detail.steps.length).toBe(6)
    expect(detail.stepsEmpty).toBeNull()
    expect(detail.history).toBeNull()
  })

  it('an exercise without steps says so', () => {
    const { engine } = onDb()
    const detail = exerciseDetail(engine.view(), 'Push_Press', 'kg')
    expect(detail).toMatchObject({ status: 'found', steps: [], stepsEmpty: NO_STEPS })
    expect(NO_STEPS).toBe('No steps written for this exercise yet.')
  })

  it('history shows the best set, the last session as w × r and the PR session, in the settings unit', () => {
    const s = onDb()
    history(s.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-01')
    history(
      s.engine,
      null,
      [
        { exerciseId: SQUAT, kg: 120, reps: 3 },
        { exerciseId: SQUAT, kg: 110, reps: 5 },
      ],
      '2026-11-08',
    )
    history(s.engine, null, [{ exerciseId: SQUAT, kg: 110, reps: 5 }], '2026-11-15')
    const kg = exerciseDetail(s.engine.view(), SQUAT, 'kg')
    if (kg.status !== 'found' || kg.history === null) throw new Error('no history')
    expect(kg.history.best).toBe('120 kg total × 3')
    expect(kg.history.last).toEqual({ date: '15 Nov 2026', sets: '110 kg total × 5' })
    expect(kg.history.sessions.map((x) => [x.date, x.sets, x.pr])).toEqual([
      ['15 Nov 2026', '110 kg total × 5', false],
      ['8 Nov 2026', '120 kg total × 3, 110 kg total × 5', true],
      ['1 Nov 2026', '100 kg total × 5', false],
    ])
    expect(kg.history.chart.top.map((p) => p.value)).toEqual([100, 120, 110])
    expect(kg.history.chart.e1rm).toHaveLength(3)
    expect(kg.history.unit).toBe('kg')

    const lb = exerciseDetail(s.engine.view(), SQUAT, 'lb')
    if (lb.status !== 'found' || lb.history === null) throw new Error('no history')
    expect(lb.history.best).toBe('264.6 lb total × 3')
    expect(lb.history.chart.top[1]?.value).toBeCloseTo(264.555, 2)
  })

  it('est. 1RM toggle is offered only for loaded exercises', () => {
    const s = onDb()
    history(s.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-01')
    history(s.engine, null, [{ exerciseId: 'Pullups', kg: 0, reps: 8 }], '2026-11-01')
    const loaded = exerciseDetail(s.engine.view(), SQUAT, 'kg')
    const unloaded = exerciseDetail(s.engine.view(), 'Pullups', 'kg')
    expect(loaded.status === 'found' && loaded.history?.offersE1rm).toBe(true)
    expect(unloaded.status === 'found' && unloaded.history?.offersE1rm).toBe(false)
  })

  it('chart values read in the unit, to one decimal, or as reps', () => {
    expect(chartValueText(264.555, 'lb')).toBe('264.6 lb')
    expect(chartValueText(100, 'kg')).toBe('100 kg')
    expect(chartValueText(12, 'reps')).toBe('12 reps')
  })
})
