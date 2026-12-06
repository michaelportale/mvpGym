import { describe, expect, it } from 'vitest'
import { NOW, TODAY } from '../plan/plan-fixtures.ts'
import { newId, onDb, relaunch } from '../train/train-fixtures.ts'
import {
  canRemoveToday,
  removeTodayWeighIn,
  saveTodayWeighIn,
  todayLine,
  todayWeighIn,
  weighInHistory,
} from './weigh-in-model.ts'

const ctx = { nowIso: NOW, today: TODAY }

describe("today's weigh-in", () => {
  it('saves one entry for today in the settings unit and replaces it on a second save', () => {
    const { engine } = onDb()
    expect(todayWeighIn(engine.view(), TODAY, 'kg')).toBeNull()
    expect(saveTodayWeighIn(engine, '81.4', 'kg', ctx, { newId }).status).toBe('saved')
    expect(todayWeighIn(engine.view(), TODAY, 'kg')).toBe('81.4 kg')
    expect(saveTodayWeighIn(engine, '81.0', 'kg', ctx, { newId }).status).toBe('saved')
    expect(engine.view().list('weigh_ins')).toHaveLength(1)
    expect(todayWeighIn(engine.view(), TODAY, 'lb')).toBe('178.6 lb')
  })

  it('refuses an empty, zero or impossible weight without writing', () => {
    const { engine } = onDb()
    for (const typed of ['', '0', 'abc', '1200'])
      expect(saveTodayWeighIn(engine, typed, 'lb', ctx, { newId })).toEqual({
        status: 'refused',
        reason: 'Enter your weight, up to 1000 lb.',
      })
    expect(engine.view().list('weigh_ins')).toEqual([])
  })
})

describe('weigh-ins (A6)', () => {
  const health = (engine: ReturnType<typeof onDb>['engine'], value: number) =>
    engine.mutate('setWeighIn', {
      id: newId(),
      day: TODAY,
      load: { value, unit: 'kg' },
      measuredAt: '2026-12-05T07:00:00.000+01:00',
      source: 'health',
      healthSampleId: 'sample-1',
    })

  it('a weigh-in typed offline shows in the view at once and in the pending count', () => {
    const { engine } = onDb()
    expect(saveTodayWeighIn(engine, '81,44', 'kg', ctx, { newId }).status).toBe('saved')
    expect(todayWeighIn(engine.view(), TODAY, 'kg')).toBe('81.4 kg')
    expect(engine.pending().filter((m) => m.name === 'setWeighIn')).toHaveLength(1)
    expect(todayLine(engine.view(), engine.pending(), TODAY, 'kg')).toEqual({
      text: 'Today: 81.4 kg',
      health: null,
      waiting: 'Will sync later',
    })
  })

  it('today line shows the value, the Health marker, or nothing', () => {
    const { engine } = onDb()
    expect(todayLine(engine.view(), [], TODAY, 'kg')).toBeNull()
    health(engine, 80)
    expect(todayLine(engine.view(), [], TODAY, 'kg')).toEqual({
      text: 'Today: 80 kg',
      health: '(from Apple Health)',
      waiting: null,
    })
    saveTodayWeighIn(engine, '81.4', 'kg', ctx, { newId })
    expect(todayLine(engine.view(), [], TODAY, 'kg')?.health).toBeNull()
  })

  it('remove is offered only for a manual entry today', () => {
    const { engine } = onDb()
    expect(canRemoveToday(engine.view(), TODAY)).toBe(false)
    health(engine, 80)
    expect(canRemoveToday(engine.view(), TODAY)).toBe(false)
    saveTodayWeighIn(engine, '81.4', 'kg', ctx, { newId })
    expect(canRemoveToday(engine.view(), TODAY)).toBe(true)
    expect(canRemoveToday(engine.view(), '2026-12-06')).toBe(false)
    expect(removeTodayWeighIn(engine, TODAY).status).toBe('saved')
    expect(todayLine(engine.view(), [], TODAY, 'kg')).toBeNull()
    expect(canRemoveToday(engine.view(), TODAY)).toBe(false)
  })

  it('state survives a new engine over the same storage', () => {
    const first = onDb()
    saveTodayWeighIn(first.engine, '81.4', 'kg', ctx, { newId })
    const again = relaunch(first)
    expect(todayLine(again.engine.view(), again.engine.pending(), TODAY, 'kg')?.text).toBe(
      'Today: 81.4 kg',
    )
    expect(weighInHistory(again.engine.view(), 'lb')).toEqual([
      { day: TODAY, date: '5 Dec 2026', value: '179.5 lb', health: false },
    ])
  })
})
