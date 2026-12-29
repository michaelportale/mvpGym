import { describe, expect, it } from 'vitest'
import {
  clockText,
  displayLoad,
  editedLoad,
  flagMessage,
  largeLoad,
  loadText,
  plateText,
  prSetText,
  rowCues,
  rowTag,
  setName,
  setRowText,
  setsText,
  spokenLoad,
  typedLoadText,
  wallTime,
} from './format.ts'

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

  it('a per-hand load reads each (S18)', () => {
    expect(loadText({ value: 20, unit: 'lb' }, 'lb', 'each')).toBe('20 lb each')
    expect(loadText({ value: 20, unit: 'lb' }, 'lb', 'total')).toBe('20 lb total')
    expect(loadText({ value: 20, unit: 'lb' }, 'lb')).toBe('20 lb')
    expect(loadText({ value: 90, unit: 'lb' }, 'kg', 'perSide')).toBe('40.8 kg per side')
    // A stack or setting number is the machine's own: never converted, no unit.
    expect(loadText({ value: 120, unit: 'lb' }, 'kg', 'stack')).toBe('Stack 120')
    expect(loadText({ value: 7, unit: 'lb' }, 'kg', 'setting')).toBe('Setting 7')
    expect(spokenLoad({ value: 120, unit: 'lb' }, 'kg', 'stack')).toEqual({
      value: 120,
      unit: 'lb',
    })
    expect(typedLoadText('70', 'lb', 'each')).toBe('70 lb each')
    expect(typedLoadText('90', 'lb', 'perSide')).toBe('90 lb per side')
    expect(typedLoadText('120', 'lb', 'stack')).toBe('Stack 120')
    expect(typedLoadText('', 'lb', 'total')).toBe('No weight')
    expect(loadText(null, 'lb', 'each')).toBe('No weight')
  })

  it('names and tags a set by kind, drop or burst, and side', () => {
    const set = (over: Partial<Parameters<typeof setName>[0]>) => ({
      kind: 'working' as const,
      number: 2,
      sub: null,
      side: null,
      ...over,
    })
    expect(setName(set({}))).toBe('set 2')
    expect(setName(set({ kind: 'warmup', number: 1 }))).toBe('warm-up 1')
    expect(setName(set({ kind: 'drop', sub: 1 }))).toBe('set 2, drop 1')
    expect(setName(set({ kind: 'burst', sub: 3 }))).toBe('set 2, burst 3')
    expect(setName(set({ side: 'left' }))).toBe('set 2, left side')
    expect(rowTag(set({}))).toBe('2')
    expect(rowTag(set({ kind: 'warmup', number: 1 }))).toBe('W1')
    expect(rowTag(set({ side: 'right' }))).toBe('2R')
    expect(rowTag(set({ kind: 'drop', sub: 1 }))).toBe('2D1')
    expect(rowTag(set({ kind: 'burst', sub: 2 }))).toBe('2B2')
  })

  it('the plate line reads per-side plates, bar only, or the loadable load and the gap (S15)', () => {
    expect(plateText(null, 'kg')).toBeNull()
    expect(plateText({ perSide: [], loadable: 20, remainder: 0, barOnly: true }, 'kg')).toBe(
      'Bar only',
    )
    expect(
      plateText({ perSide: [25, 15], loadable: 100, remainder: 0, barOnly: false }, 'kg'),
    ).toBe('Per side: 25 + 15 kg')
    expect(
      plateText({ perSide: [20, 2.5], loadable: 65, remainder: 1, barOnly: false }, 'kg'),
    ).toBe('Per side: 20 + 2.5 kg. Loads 65 kg, 1 kg short')
  })

  it('a set row with an empty field says it is not set, never a dash', () => {
    const kg = { value: 100, unit: 'kg' } as const
    expect(setRowText(kg, 8, 'kg')).toBe('100 kg × 8')
    expect(setRowText(kg, null, 'kg')).toBe('100 kg, reps not set')
    expect(setRowText(null, 8, 'kg')).toBe('No weight × 8')
    expect(setRowText(null, null, 'kg')).toBe('Weight and reps not set')
    expect(setRowText({ value: 20, unit: 'lb' }, 10, 'lb', 'each')).toBe('20 lb each × 10')
  })

  it('done, current and to-do rows differ by a mark or word, not colour alone', () => {
    for (const draft of [null, 'draft', 'not_saved'] as const) {
      const done = rowCues('done', draft).join()
      const active = rowCues('active', draft).join()
      const pending = rowCues('pending', draft).join()
      expect(new Set([done, active, pending]).size).toBe(3)
    }
    expect(rowCues('done', null)).toEqual(['tick'])
    expect(rowCues('active', 'draft')).toEqual(['Draft', 'Next'])
    expect(rowCues('pending', 'not_saved')).toEqual(['Not saved'])
  })
})

describe('prSetText', () => {
  it('says assist on screen and to VoiceOver, and reads no assistance logged as none', () => {
    const kg = (value: number) => ({ value, unit: 'kg' as const })
    expect(prSetText({ load: kg(100), reps: 5, assisted: false }, 'kg')).toEqual({
      text: '100 kg × 5',
      label: '100 kilograms, 5 reps',
    })
    // Step 3d: the record set's basis, when it has one.
    expect(prSetText({ load: kg(100), reps: 5, assisted: false, basis: 'perSide' }, 'kg')).toEqual({
      text: '100 kg per side × 5',
      label: '100 kilograms per side, 5 reps',
    })
    expect(
      prSetText(
        { load: { value: 120, unit: 'lb' }, reps: 8, assisted: false, basis: 'stack' },
        'kg',
      ),
    ).toEqual({ text: 'Stack 120 × 8', label: 'stack 120, 8 reps' })
    expect(prSetText({ load: kg(20), reps: 8, assisted: true }, 'lb')).toEqual({
      text: '44.1 lb assist × 8',
      label: '44.1 pounds of assistance, 8 reps',
    })
    expect(prSetText({ load: null, reps: 3, assisted: true }, 'kg')).toEqual({
      text: 'No assist × 3',
      label: 'no assistance, 3 reps',
    })
  })
})

describe('the large weight in Focus', () => {
  it('keeps the figure alone, with its unit and basis in the label', () => {
    expect(largeLoad('62.5', 'kg', 'total')).toEqual({ label: 'Weight, kg total', figure: '62.5' })
    expect(largeLoad('90', 'lb', 'perSide')).toEqual({ label: 'Weight, lb per side', figure: '90' })
    expect(largeLoad('80', 'kg', null)).toEqual({ label: 'Weight, kg', figure: '80' })
    expect(largeLoad('120', 'lb', 'stack')).toEqual({ label: 'Weight, stack', figure: '120' })
    expect(largeLoad('', 'kg', 'total')).toEqual({ label: 'Weight, kg total', figure: 'Not set' })
  })
})

describe('setsText', () => {
  it('says one set as one', () => {
    expect([0, 1, 3].map(setsText)).toEqual(['0 sets', '1 set', '3 sets'])
  })
})
