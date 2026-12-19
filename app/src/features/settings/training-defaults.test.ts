import { describe, expect, it } from 'vitest'
import { onDb, withSettings } from '../train/train-fixtures.ts'
import {
  clearError,
  defaultsDraftOf,
  defaultsPlaceholders,
  parseDefaults,
  saveTrainingDefaults,
} from './training-defaults.ts'

const blank = { rest: '', burstRest: '', bar: '', plates: '' }

describe('training defaults (D4)', () => {
  it('reads blank fields when nothing is set, with the register defaults as placeholders', () => {
    expect(defaultsDraftOf([{ id: 'u1', unit: 'kg' }], 'kg')).toEqual(blank)
    expect(defaultsDraftOf([], 'kg')).toEqual(blank)
    expect(defaultsPlaceholders('kg')).toEqual({
      rest: '120',
      burstRest: '15',
      bar: '20',
      plates: '25, 20, 15, 10, 5, 2.5, 1.25',
    })
    expect(defaultsPlaceholders('lb').bar).toBe('45')
  })

  it('reads saved values in the settings unit', () => {
    const rows = [
      {
        id: 'u1',
        restSeconds: 120,
        burstRestSeconds: 20,
        bar: { value: 15, unit: 'kg' },
        plates: { unit: 'kg', sizes: [20, 10, 5, 2.5] },
      },
    ]
    expect(defaultsDraftOf(rows, 'kg')).toEqual({
      rest: '120',
      burstRest: '20',
      bar: '15',
      plates: '20, 10, 5, 2.5',
    })
    expect(defaultsDraftOf(rows, 'lb').bar).toBe('33.1')
  })

  it('parses like the settings schema and names each bad field', () => {
    expect(
      parseDefaults({ rest: ' 120 ', burstRest: '', bar: '15', plates: '10, 20 , 2.5  20' }, 'kg'),
    ).toEqual({
      ok: true,
      patch: {
        restSeconds: 120,
        burstRestSeconds: null,
        bar: { value: 15, unit: 'kg' },
        plates: { unit: 'kg', sizes: [20, 10, 2.5] },
      },
    })
    const bad = parseDefaults({ rest: '0', burstRest: '601', bar: '-5', plates: '0, 10' }, 'kg')
    expect(bad.ok).toBe(false)
    if (bad.ok) return
    expect(Object.keys(bad.errors).sort()).toEqual(['bar', 'burstRest', 'plates', 'rest'])
    for (const [field, text] of [
      ['rest', '3601'],
      ['rest', '90.5'],
      ['rest', 'abc'],
      ['burstRest', '0'],
      ['bar', 'x'],
      ['plates', '101'],
      ['plates', Array.from({ length: 21 }, (_, i) => String(i + 1)).join(',')],
      ['plates', '5, a'],
      ['plates', '0.2'],
      ['plates', '20, 0.004'],
    ] as const) {
      const result = parseDefaults({ ...blank, [field]: text }, 'lb')
      expect(result.ok, `${field} ${text}`).toBe(false)
    }
  })

  it('a comma between digits is ambiguous (2,5 or 2 and 5), so it is refused with a hint', () => {
    for (const plates of ['2,5', '20, 2,5', '20,10']) {
      const result = parseDefaults({ ...blank, plates }, 'kg')
      expect(result, plates).toEqual({
        ok: false,
        errors: {
          plates:
            'Separate plates with a comma and a space (20, 10) and use a dot for decimals (2.5).',
        },
      })
    }
  })

  it("editing a field clears only that field's error", () => {
    const errors = { rest: 'bad rest', plates: 'bad plates' }
    expect(clearError(errors, 'rest')).toEqual({ plates: 'bad plates' })
    expect(clearError(errors, 'bar')).toBe(errors)
  })

  it('saves only the changed fields through updateSettings, and blank resets to the default', () => {
    const s = withSettings(onDb(), { bar: { value: 15, unit: 'kg' } })
    const rows = () => s.engine.view().list('settings')
    const id = rows()[0]?.id as string
    const inLb = () => defaultsDraftOf(rows(), 'lb')
    const inKg = () => defaultsDraftOf(rows(), 'kg')
    // The bar shows converted to lb; leaving it untouched must not rewrite it in lb.
    const before = inLb()
    expect(saveTrainingDefaults(s.engine, id, { ...before, rest: '150' }, before, 'lb')).toEqual({
      status: 'saved',
    })
    expect(rows()[0]).toMatchObject({ restSeconds: 150, bar: { value: 15, unit: 'kg' } })
    expect(saveTrainingDefaults(s.engine, id, inLb(), inLb(), 'lb')).toEqual({
      status: 'unchanged',
    })
    const cleared = { ...inKg(), bar: '', plates: '45, 25, 10' }
    expect(saveTrainingDefaults(s.engine, id, cleared, inKg(), 'kg')).toEqual({ status: 'saved' })
    expect(rows()[0]).toMatchObject({ bar: null, plates: { unit: 'kg', sizes: [45, 25, 10] } })
    expect(
      saveTrainingDefaults(s.engine, id, { ...inKg(), rest: '0' }, inKg(), 'kg'),
    ).toMatchObject({ status: 'refused', errors: { rest: expect.any(String) } })
    expect(rows()[0]?.restSeconds).toBe(150)
  })

  it('a stored value the form would refuse does not block saving another field', () => {
    // An agent (or a unit conversion) left a plate below the form's 0.25 minimum.
    const s = withSettings(onDb(), { plates: { unit: 'kg', sizes: [20, 0.1] } })
    const rows = () => s.engine.view().list('settings')
    const id = rows()[0]?.id as string
    const saved = defaultsDraftOf(rows(), 'kg')
    expect(saved.plates).toBe('20, 0.1')
    expect(saveTrainingDefaults(s.engine, id, { ...saved, rest: '120' }, saved, 'kg')).toEqual({
      status: 'saved',
    })
    expect(rows()[0]).toMatchObject({ restSeconds: 120, plates: { unit: 'kg', sizes: [20, 0.1] } })
    // Editing the plates themselves still checks them.
    expect(
      saveTrainingDefaults(s.engine, id, { ...saved, plates: '20, 0.2' }, saved, 'kg'),
    ).toMatchObject({ status: 'refused', errors: { plates: expect.any(String) } })
  })
})
