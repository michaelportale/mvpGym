import { describe, expect, it } from 'vitest'
import { TODAY } from '../plan/plan-fixtures.ts'
import { history, newId, onDb, type Session, withSettings } from '../train/train-fixtures.ts'
import {
  addSupplement,
  clearDay,
  draftFor,
  last14,
  removeSupplement,
  saveDay,
  saveTarget,
  saveTargetEdit,
  supplementsFor,
  targetDrafts,
  tickSupplement,
  todayCard,
  todaySummary,
  weekCard,
} from './nutrition-model.ts'

const ctx = { today: TODAY }
const deps = { newId }
const full = { kcal: '2100', proteinG: '150', carbsG: '220,5', fatG: '70', fiberG: '30' }

function seeded(targets?: unknown): Session {
  return withSettings(onDb(), targets === undefined ? {} : { nutritionTargets: targets })
}

const noTargets = { kcal: null, proteinG: null, fiberG: null }

describe('nutrition today card', () => {
  it('today card shows the empty line and Log when nothing is logged', () => {
    const { engine } = seeded()
    expect(todayCard(engine.view(), TODAY)).toEqual({
      dayType: 'rest',
      typeText: 'Rest day',
      empty: 'Not logged today',
      headline: null,
      rows: [],
      action: 'Log',
    })
  })

  it('today card shows targets only for the day type that has them', () => {
    const targets = {
      training: { kcal: 2500, proteinG: 160, fiberG: null },
      rest: noTargets,
    }
    const { engine } = seeded(targets)
    expect(saveDay(engine, { ...draftFor(engine.view(), TODAY), fields: full }, ctx, deps)).toEqual(
      { status: 'saved' },
    )
    const rest = todayCard(engine.view(), TODAY)
    expect(rest.headline).toBe('2100 kcal')
    expect(rest.rows.every((row) => row.target === null)).toBe(true)
    const draft = draftFor(engine.view(), TODAY)
    saveDay(engine, { ...draft, dayType: 'training' }, ctx, deps)
    const training = todayCard(engine.view(), TODAY)
    expect(training.typeText).toBe('Training day')
    expect(training.headline).toBe('2100 of 2500 kcal')
    expect(training.action).toBe('Edit')
    expect(training.rows).toEqual([
      { field: 'proteinG', label: 'Protein', value: '150 g', target: 'of 160 g' },
      { field: 'carbsG', label: 'Carbs', value: '220.5 g', target: null },
      { field: 'fatG', label: 'Fat', value: '70 g', target: null },
      { field: 'fiberG', label: 'Fiber', value: '30 g', target: null },
    ])
  })

  it('pre-fills a day as training when a workout ended that day', () => {
    const { engine } = seeded()
    history(engine, null, [], TODAY)
    expect(draftFor(engine.view(), TODAY).dayType).toBe('training')
    expect(todayCard(engine.view(), TODAY).typeText).toBe('Training day')
  })
})

describe('nutrition entry', () => {
  it('refuses a future day, missing totals and values past the bounds without writing', () => {
    const { engine } = seeded()
    const draft = draftFor(engine.view(), TODAY)
    expect(saveDay(engine, { ...draft, day: '2026-12-06', fields: full }, ctx, deps)).toEqual({
      status: 'refused',
      reason: 'Pick today or an earlier day.',
    })
    expect(saveDay(engine, { ...draft, fields: { ...full, fatG: '' } }, ctx, deps)).toEqual({
      status: 'refused',
      reason: 'Enter fat in grams, 0 to 2000.',
    })
    expect(saveDay(engine, { ...draft, fields: { ...full, kcal: '20001' } }, ctx, deps)).toEqual({
      status: 'refused',
      reason: 'Enter calories, 0 to 20000.',
    })
    expect(saveDay(engine, { ...draft, fields: full, note: 'x'.repeat(501) }, ctx, deps)).toEqual({
      status: 'refused',
      reason: 'Keep the note to 500 characters.',
    })
    expect(engine.view().list('nutrition_days')).toEqual([])
  })

  it('clearing a day keeps its ticks and reads as not logged', () => {
    const { engine } = seeded()
    expect(addSupplement(engine, 'Creatine', deps)).toEqual({ status: 'saved' })
    const [creatine] = supplementsFor(engine.view(), TODAY)
    if (creatine === undefined) throw new Error('no supplement')
    tickSupplement(engine, TODAY, creatine.id, true, deps)
    saveDay(
      engine,
      { ...draftFor(engine.view(), TODAY), fields: full, note: ' Felt good ' },
      ctx,
      deps,
    )
    expect(draftFor(engine.view(), TODAY).note).toBe('Felt good')
    expect(clearDay(engine, TODAY)).toEqual({ status: 'saved' })
    expect(todayCard(engine.view(), TODAY).empty).toBe('Not logged today')
    expect(supplementsFor(engine.view(), TODAY)).toEqual([
      { id: creatine.id, name: 'Creatine', taken: true },
    ])
  })

  it('refuses a blank or duplicate supplement and keeps a removed one on its past days', () => {
    const { engine } = seeded()
    addSupplement(engine, 'Creatine', deps)
    expect(addSupplement(engine, ' creatine', deps)).toEqual({
      status: 'refused',
      reason: 'Creatine is already on your list.',
    })
    expect(addSupplement(engine, '  ', deps)).toEqual({
      status: 'refused',
      reason: 'Enter a name.',
    })
    const [creatine] = supplementsFor(engine.view(), TODAY)
    if (creatine === undefined) throw new Error('no supplement')
    tickSupplement(engine, '2026-12-04', creatine.id, true, deps)
    expect(removeSupplement(engine, creatine.id)).toEqual({ status: 'saved' })
    expect(supplementsFor(engine.view(), TODAY)).toEqual([])
    expect(supplementsFor(engine.view(), '2026-12-04')).toEqual([
      { id: creatine.id, name: 'Creatine', taken: true },
    ])
  })

  it('sets and clears one target at a time', () => {
    const { engine } = seeded()
    expect(saveTarget(engine, 'training', 'proteinG', '160')).toEqual({ status: 'saved' })
    expect(saveTarget(engine, 'training', 'kcal', '2500')).toEqual({ status: 'saved' })
    expect(saveTarget(engine, 'training', 'kcal', '')).toEqual({ status: 'saved' })
    expect(saveTarget(engine, 'rest', 'fiberG', '-1')).toEqual({
      status: 'refused',
      reason: 'Enter fiber in grams, 0 to 2000, or leave it blank.',
    })
    const settings = engine.view().list('settings')[0]
    expect(settings?.nutritionTargets).toEqual({
      training: { kcal: null, proteinG: 160, fiberG: null },
      rest: noTargets,
    })
  })
})

describe('nutrition targets sheet', () => {
  it('a target changed after the sheet opened is not cleared by blurring its untouched field', () => {
    const { engine } = seeded()
    const opened = targetDrafts(engine.view())
    // An agent (or another device) sets the target while the sheet is open.
    saveTarget(engine, 'training', 'kcal', '2500')
    const before = engine.pending().length
    expect(saveTargetEdit(engine, opened, opened, 'training', 'kcal')).toEqual({
      status: 'unchanged',
    })
    expect(engine.pending()).toHaveLength(before)
    expect(engine.view().list('settings')[0]?.nutritionTargets).toMatchObject({
      training: { kcal: 2500 },
    })
    const typed = { ...opened, training: { ...opened.training, proteinG: '160' } }
    expect(saveTargetEdit(engine, opened, typed, 'training', 'proteinG')).toEqual({
      status: 'saved',
    })
    expect(engine.view().list('settings')[0]?.nutritionTargets).toMatchObject({
      training: { kcal: 2500, proteinG: 160 },
    })
  })
})

describe('nutrition week and history', () => {
  it('week card renders dashes, not NaN, for an empty week', () => {
    const { engine } = seeded()
    const week = weekCard(engine.view(), { today: TODAY, weeksBack: 0 })
    expect(week.title).toBe('30 Nov – 6 Dec')
    expect(week.logged).toBe('0 of 7 days logged')
    expect(week.rows.map((row) => row.value)).toEqual(['—', '—', '—', '—', '—'])
    expect(week.protein).toBe('—')
    expect(week.weighIn).toBe('—')
    expect(week.canGoForward).toBe(false)
    expect(JSON.stringify(week)).not.toContain('NaN')
  })

  it('week card averages logged days against targets and reads the weigh-ins', () => {
    const { engine } = seeded({
      training: { kcal: 2500, proteinG: 150, fiberG: null },
      rest: noTargets,
    })
    const draft = draftFor(engine.view(), TODAY)
    saveDay(engine, { ...draft, dayType: 'training', fields: full }, ctx, deps)
    saveDay(
      engine,
      {
        ...draft,
        day: '2026-12-04',
        dayType: 'training',
        fields: { ...full, kcal: '1900', proteinG: '100' },
      },
      ctx,
      deps,
    )
    engine.mutate('setWeighIn', {
      id: newId(),
      day: '2026-12-03',
      load: { value: 80, unit: 'kg' },
      measuredAt: '2026-12-03T07:00:00+01:00',
      source: 'manual',
      healthSampleId: null,
    })
    const week = weekCard(engine.view(), { today: TODAY, weeksBack: 0 })
    expect(week.logged).toBe('2 of 7 days logged')
    expect(week.rows[0]).toEqual({ label: 'Calories', value: '2000 kcal', target: 'of 2500 kcal' })
    expect(week.protein).toBe('Protein target hit on 1 of 2 days')
    expect(week.weighIn).toBe('80 kg average')
  })

  it('last 14 days list newest first with Clear only on logged days', () => {
    const { engine } = seeded()
    const draft = draftFor(engine.view(), TODAY)
    saveDay(engine, { ...draft, day: '2026-12-03', fields: full }, ctx, deps)
    const days = last14(engine.view(), TODAY)
    expect(days).toHaveLength(14)
    expect(days[0]?.day).toBe(TODAY)
    expect(days[13]?.day).toBe('2026-11-22')
    const logged = days.filter((d) => d.canClear)
    expect(logged.map((d) => d.day)).toEqual(['2026-12-03'])
    expect(logged[0]?.summary).toBe('2100 kcal · 150 g protein')
    expect(days[0]?.summary).toBe('Not logged')
  })
})

describe('nutrition summary on Today', () => {
  it('today summary says not logged, then calories and protein against targets', () => {
    const targets = {
      training: { kcal: 2500, proteinG: 160, fiberG: null },
      rest: { kcal: 2500, proteinG: 160, fiberG: null },
    }
    const { engine } = seeded(targets)
    expect(todaySummary(todayCard(engine.view(), TODAY))).toBe('Not logged today')
    saveDay(engine, { ...draftFor(engine.view(), TODAY), fields: full }, ctx, deps)
    const line = todaySummary(todayCard(engine.view(), TODAY))
    expect(line.startsWith('2100 of 2500 kcal · Protein 150')).toBe(true)
    expect(line.endsWith('of 160 g')).toBe(true)
  })
})

it('a target under 800 from before the limits is not shown', () => {
  const low = { kcal: 640, proteinG: 90, fiberG: null }
  const { engine } = seeded({ training: low, rest: low })
  saveDay(engine, { ...draftFor(engine.view(), TODAY), fields: full }, ctx, deps)
  expect(todayCard(engine.view(), TODAY).headline).toBe('2100 kcal')
  expect(targetDrafts(engine.view()).rest).toEqual({ kcal: '', proteinG: '90', fiberG: '' })
})
