import { describe, expect, it } from 'vitest'
import { NOW, TODAY, withPlan } from '../plan/plan-fixtures.ts'
import { planOf } from '../plan/schedule-model.ts'
import { BENCH, history, onDb } from '../train/train-fixtures.ts'
import { aimsDraft, coverageReport, reduceAims, saveAims } from './coverage-model.ts'

const ctx = { nowIso: NOW, today: TODAY }

describe('coverage report and aims (§8)', () => {
  it('aims editor saves only on explicit save', () => {
    const { engine } = withPlan(onDb(), { aims: { lats: { days: 3 } } })
    let draft = aimsDraft(planOf(engine.view()))
    draft = reduceAims(draft, { kind: 'days', muscle: 'chest', value: 3 })
    draft = reduceAims(draft, { kind: 'sets', muscle: 'chest', value: 12 })
    draft = reduceAims(draft, { kind: 'reset', muscle: 'lats' })
    // Nothing is written while editing.
    expect(planOf(engine.view())?.aims).toEqual({ lats: { days: 3 } })
    expect(saveAims(engine, draft).status).toBe('saved')
    expect(planOf(engine.view())?.aims).toEqual({ chest: { days: 3, sets: 12 } })
  })

  it('saving aims sends only the muscles that changed', () => {
    const { engine } = withPlan(onDb(), { aims: { lats: { days: 3 }, chest: { days: 2 } } })
    const opened = aimsDraft(planOf(engine.view()))
    expect(saveAims(engine, opened)).toEqual({ status: 'saved' })
    expect(engine.pending()).toEqual([])
    const draft = reduceAims(opened, { kind: 'days', muscle: 'chest', value: 4 })
    expect(saveAims(engine, draft)).toEqual({ status: 'saved' })
    expect(engine.pending().map((m) => [m.name, m.args])).toEqual([
      ['editPlan', { id: planOf(engine.view())?.id, patch: { aims: { chest: { days: 4 } } } }],
    ])
  })

  it('aims stay within 0 to 7 days and 0 to 100 sets', () => {
    let draft = aimsDraft(null)
    draft = reduceAims(draft, { kind: 'days', muscle: 'chest', value: 9 })
    draft = reduceAims(draft, { kind: 'sets', muscle: 'chest', value: -2 })
    expect(draft.chest).toEqual({ days: 7, sets: 0 })
  })

  it('full report with nothing counted explains what fills it', () => {
    const { engine } = withPlan(onDb())
    const report = coverageReport(engine.view(), ctx)
    expect(report.rows).toEqual([])
    expect(report.empty).toBe(
      'Nothing counted in the last 7 days. Completed working sets fill this in: each counts 1 set for its main muscles and ½ for the muscles it also works.',
    )
    expect(JSON.stringify(report)).not.toMatch(/NaN|undefined/)
  })

  it('a press gives direct chest and fractional triceps with the aim compared, never judged', () => {
    const { engine } = withPlan(onDb())
    history(
      engine,
      null,
      [
        { exerciseId: BENCH, kg: 80, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 5 },
      ],
      TODAY,
    )
    const report = coverageReport(engine.view(), ctx)
    const chest = report.rows.find((r) => r.muscle === 'chest')
    const triceps = report.rows.find((r) => r.muscle === 'triceps')
    expect(chest).toMatchObject({ direct: 3, secondary: 0, estimate: '3', days: '1 of 2 days' })
    expect(triceps).toMatchObject({
      direct: 0,
      secondary: 3,
      estimate: '≈1.5',
      days: '0 of 2 days',
    })
    expect(report.shades.chest).toBe(1)
    expect(report.shades.triceps).toBe(0.5)
    expect(JSON.stringify(report)).not.toMatch(/sufficient|deficient|optimal/i)
  })
})
