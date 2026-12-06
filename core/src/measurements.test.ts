import { describe, expect, it } from 'vitest'
import {
  checkMeasurementInput,
  LENGTH_FIELDS,
  latestAndChange,
  type MeasurementRow,
  measurementSeries,
  pickField,
} from './measurements.ts'

const row = (
  day: string,
  values: MeasurementRow['values'],
  bodyFatPercent: number | null = null,
): MeasurementRow => ({ day, values, bodyFatPercent })

const TODAY = '2026-12-05'

describe('checkMeasurementInput', () => {
  it('accepts a valid entry', () => {
    expect(checkMeasurementInput(row(TODAY, { waist: 32.5 }), TODAY)).toBeNull()
    expect(checkMeasurementInput(row(TODAY, {}, 18), TODAY)).toBeNull()
    expect(checkMeasurementInput(row(TODAY, { neck: 120 }, 100), TODAY)).toBeNull()
  })

  it('body fat over 100 is refused; a length at or below 0 or above 120 in is refused', () => {
    for (const bad of [
      row(TODAY, {}, 100.1),
      row(TODAY, {}, 0),
      row(TODAY, {}, -1),
      row(TODAY, { waist: 0 }),
      row(TODAY, { waist: -3 }),
      row(TODAY, { chest: 120.1 }),
      row(TODAY, { hips: Number.NaN }),
      row(TODAY, { waist: 30, leftCalf: Number.POSITIVE_INFINITY }),
    ]) {
      expect(checkMeasurementInput(bad, TODAY)).toBe('out_of_range')
    }
  })

  it('an entry with no values is refused', () => {
    expect(checkMeasurementInput(row(TODAY, {}), TODAY)).toBe('no_values')
    expect(checkMeasurementInput(row(TODAY, { waist: null }), TODAY)).toBe('no_values')
  })

  it('a future day is refused', () => {
    expect(checkMeasurementInput(row('2026-12-06', { waist: 32 }), TODAY)).toBe('future_day')
    expect(checkMeasurementInput(row('2026-02-30', { waist: 32 }), TODAY)).toBe('invalid_day')
  })
})

describe('measurementSeries', () => {
  it('measurementSeries reads inches, skips nulls, and has no NaN when empty', () => {
    const rows = [
      row('2026-12-01', { waist: 33 }),
      row('2026-11-20', { waist: 34, chest: 40 }),
      row('2026-11-25', { chest: 41 }),
      row('2026-11-28', { waist: null }, 20),
    ]
    expect(measurementSeries(rows, 'waist', { today: TODAY, rangeDays: null })).toEqual([
      { day: '2026-11-20', value: 34 },
      { day: '2026-12-01', value: 33 },
    ])
    expect(measurementSeries(rows, 'bodyFatPercent', { today: TODAY, rangeDays: null })).toEqual([
      { day: '2026-11-28', value: 20 },
    ])
    expect(measurementSeries([], 'waist', { today: TODAY, rangeDays: 30 })).toEqual([])
    expect(latestAndChange([], 'waist')).toBeNull()
  })

  it('the range cuts the series but latest and change use the whole history', () => {
    const rows = [row('2026-08-01', { waist: 36 }), row('2026-12-01', { waist: 33.5 })]
    expect(measurementSeries(rows, 'waist', { today: TODAY, rangeDays: 30 })).toEqual([
      { day: '2026-12-01', value: 33.5 },
    ])
    expect(latestAndChange(rows, 'waist')).toEqual({ day: '2026-12-01', value: 33.5, change: -2.5 })
    expect(latestAndChange([rows[0] as MeasurementRow], 'waist')).toEqual({
      day: '2026-08-01',
      value: 36,
      change: null,
    })
  })

  it('throws RangeError on a bad today or range', () => {
    expect(() => measurementSeries([], 'waist', { today: 'x', rangeDays: null })).toThrow(
      RangeError,
    )
    expect(() => measurementSeries([], 'waist', { today: TODAY, rangeDays: 0 })).toThrow(RangeError)
  })
})

describe('pickField', () => {
  it('pickField falls back to waist, then the first field with data', () => {
    const rows = [row('2026-12-01', { chest: 40, leftArm: 14 }), row('2026-11-01', { waist: 33 })]
    expect(pickField(rows, 'leftArm')).toBe('leftArm')
    expect(pickField(rows, 'neck')).toBe('waist')
    expect(pickField(rows, null)).toBe('waist')
    expect(pickField([row('2026-12-01', { leftArm: 14, chest: 40 })], 'neck')).toBe('chest')
    expect(pickField([row('2026-12-01', {}, 20)], null)).toBe('bodyFatPercent')
    expect(pickField([], null)).toBe('waist')
  })

  it('lists the fork field set in inches', () => {
    expect(LENGTH_FIELDS).toEqual([
      'waist',
      'chest',
      'hips',
      'neck',
      'shoulders',
      'leftArm',
      'rightArm',
      'leftThigh',
      'rightThigh',
      'leftCalf',
      'rightCalf',
    ])
  })
})
