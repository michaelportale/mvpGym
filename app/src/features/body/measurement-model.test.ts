import type { SyncEngine } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { TODAY } from '../plan/plan-fixtures.ts'
import { newId, onDb } from '../train/train-fixtures.ts'
import {
  measurementScreen,
  removeMeasurementDay,
  saveMeasurement,
  sheetDraft,
} from './measurement-model.ts'

const ctx = { today: TODAY }
const deps = { newId }

function spied(engine: SyncEngine) {
  const calls: { name: string; args: unknown }[] = []
  const spy: SyncEngine = {
    ...engine,
    mutate(name, args) {
      calls.push({ name, args })
      return engine.mutate(name, args)
    },
  }
  return { spy, calls }
}

function log(engine: SyncEngine, day: string, fields: Record<string, string>) {
  const draft = sheetDraft(engine.view(), null, TODAY)
  return saveMeasurement(
    engine,
    { ...draft, day, fields: { ...draft.fields, ...fields } },
    ctx,
    deps,
  )
}

describe('measurements (A10)', () => {
  it('the log sheet sends only fields the user changed', () => {
    const { engine } = onDb()
    const { spy, calls } = spied(engine)
    expect(log(spy, '2026-12-01', { waist: '32,5', chest: '40', bodyFatPercent: '18' })).toEqual({
      status: 'saved',
    })
    expect(calls[0]?.args).toMatchObject({
      day: '2026-12-01',
      unit: 'in',
      values: { waist: 32.5, chest: 40 },
      bodyFatPercent: 18,
    })
    const edit = sheetDraft(spy.view(), '2026-12-01', TODAY)
    expect(edit.isNew).toBe(false)
    expect(edit.fields.waist).toBe('32.5')
    saveMeasurement(spy, { ...edit, fields: { ...edit.fields, waist: '33', chest: '' } }, ctx, deps)
    expect(calls[1]?.args).toEqual({
      id: expect.any(String),
      day: '2026-12-01',
      unit: 'in',
      values: { waist: 33, chest: null },
    })
    expect(sheetDraft(spy.view(), '2026-12-01', TODAY).fields).toMatchObject({
      waist: '33',
      chest: '',
      bodyFatPercent: '18',
    })
  })

  it('refuses a new entry on a logged day, a future day, no values and values out of range', () => {
    const { engine } = onDb()
    log(engine, '2026-12-01', { waist: '32' })
    expect(log(engine, '2026-12-01', { hips: '38' })).toEqual({
      status: 'refused',
      reason: 'Tue 1 Dec already has an entry. Edit it instead.',
    })
    expect(log(engine, '2026-12-06', { hips: '38' })).toEqual({
      status: 'refused',
      reason: 'Pick today or an earlier day.',
    })
    expect(log(engine, '2026-12-02', {})).toEqual({
      status: 'refused',
      reason: 'Enter at least one measurement.',
    })
    expect(log(engine, '2026-12-02', { neck: '121' })).toEqual({
      status: 'refused',
      reason: 'Lengths are above 0 and at most 120 in; body fat at most 100%.',
    })
    expect(log(engine, '2026-12-02', { neck: 'abc' })).toEqual({
      status: 'refused',
      reason: 'Neck must be a number.',
    })
    expect(engine.view().list('measurements')).toHaveLength(1)
  })

  it('history rows are newest first with counts and a three-field preview', () => {
    const { engine } = onDb()
    log(engine, '2026-11-20', { waist: '33' })
    log(engine, '2026-12-01', { waist: '32.5', chest: '40', hips: '38', neck: '15' })
    const screen = measurementScreen(engine.view(), {
      lastChosen: null,
      range: 'All',
      today: TODAY,
    })
    expect(screen.history).toEqual([
      {
        day: '2026-12-01',
        date: 'Tue 1 Dec',
        count: '4 values',
        preview: 'Waist 32.5 in · Chest 40 in · Hips 38 in',
      },
      { day: '2026-11-20', date: 'Fri 20 Nov', count: '1 value', preview: 'Waist 33 in' },
    ])
  })

  it('shows the latest value and change for the picked field, with the range cutting only the chart', () => {
    const { engine } = onDb()
    log(engine, '2026-08-01', { waist: '34', bodyFatPercent: '20' })
    log(engine, '2026-12-01', { waist: '32.5' })
    const screen = measurementScreen(engine.view(), { lastChosen: null, range: '1M', today: TODAY })
    expect(screen.field).toBe('waist')
    expect(screen.latest).toBe('32.5 in')
    expect(screen.change).toBe('−1.5 in since Sat 1 Aug')
    expect(screen.series).toEqual([{ day: '2026-12-01', value: 32.5 }])
    const fat = measurementScreen(engine.view(), {
      lastChosen: 'bodyFatPercent',
      range: 'All',
      today: TODAY,
    })
    expect(fat.latest).toBe('20%')
    expect(fat.change).toBeNull()
    expect(fat.fields.find((f) => f.field === 'neck')).toEqual({
      field: 'neck',
      label: 'Neck',
      hasData: false,
    })
  })

  it('delete removes the day', () => {
    const { engine } = onDb()
    log(engine, '2026-12-01', { waist: '32' })
    expect(removeMeasurementDay(engine, '2026-12-01')).toEqual({ status: 'saved' })
    expect(engine.view().list('measurements')).toEqual([])
    expect(log(engine, '2026-12-01', { waist: '31' })).toEqual({ status: 'saved' })
  })
})
