import { describe, expect, it } from 'vitest'
import { NOW, TODAY } from '../plan/plan-fixtures.ts'
import { newId, onDb } from '../train/train-fixtures.ts'
import { saveTodayWeighIn, todayWeighIn } from './weigh-in-model.ts'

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
