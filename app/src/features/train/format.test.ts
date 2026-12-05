import { describe, expect, it } from 'vitest'
import { clockText, displayLoad, editedLoad, flagMessage, loadText, wallTime } from './format.ts'

describe('train format', () => {
  it('shows a load in the settings unit, rounded to 0.1, and keeps it when already there', () => {
    expect(displayLoad({ value: 100, unit: 'kg' }, 'lb')).toEqual({ value: 220.5, unit: 'lb' })
    expect(displayLoad({ value: 225, unit: 'lb' }, 'lb')).toEqual({ value: 225, unit: 'lb' })
    expect(displayLoad(null, 'kg')).toBeNull()
    expect(loadText({ value: 100, unit: 'kg' }, 'kg')).toBe('100 kg')
    expect(loadText(null, 'kg')).toBe('No weight')
  })

  it('an unchanged stepper value keeps the load as entered; a changed one is written in the settings unit', () => {
    const entered = { value: 100, unit: 'kg' as const }
    expect(editedLoad(entered, 220.5, 'lb')).toBe(entered)
    expect(editedLoad(entered, 225, 'lb')).toEqual({ value: 225, unit: 'lb' })
    expect(editedLoad(null, null, 'kg')).toBeNull()
    expect(editedLoad(null, 20, 'kg')).toEqual({ value: 20, unit: 'kg' })
  })

  it('elapsed reads m:ss under an hour and h:mm:ss above', () => {
    expect(clockText(0)).toBe('0:00')
    expect(clockText(65_000)).toBe('1:05')
    expect(clockText(3_725_000)).toBe('1:02:05')
    expect(clockText(-5)).toBe('0:00')
  })

  it('wall time reads the instant in the session offset', () => {
    expect(wallTime('2026-12-05T20:47:00Z', 60)).toBe('21:47')
    expect(wallTime('2026-12-05T21:47:00.000+01:00', 60)).toBe('21:47')
  })

  it('every plausibility flag has a plain message', () => {
    expect(flagMessage(['load_jump'])).toMatch(/recent best/)
    expect(flagMessage(['unit_mixup'])).toMatch(/unit/)
    expect(flagMessage(['reps_jump'])).toMatch(/reps/)
  })
})
