import { describe, expect, it } from 'vitest'
import { displayLoad, loadBasis, loadLabel, loadLabelOf } from './load-label.ts'

const lb = (value: number) => ({ value, unit: 'lb' as const })
const external = { loadKind: 'external' as const, loadMeans: 'total' as const }
const pair = { loadKind: 'external' as const, loadMeans: 'each' as const }
const station = (
  loadConvention: 'total' | 'perHand' | 'perSide' | 'machineSetting',
  machineModelId: string | null = null,
) => ({ loadConvention, machineModelId })
const STACK = 'life-fitness:op-le' // one selectorized stack
const PLATES = 'hammer-strength:il-tbr'

describe('loadBasis', () => {
  it("without a station is the set's own meaning", () => {
    expect(loadBasis({ loadMeans: 'total' }, external, null)).toBe('total')
    expect(loadBasis({ loadMeans: 'each' }, external, null)).toBe('each')
    // A set from before the snapshot reads as its exercise's meaning.
    expect(loadBasis({ loadMeans: null }, pair, undefined)).toBe('each')
  })

  it('at a station says what the number is: a side, a hand, a stack or a setting', () => {
    expect(loadBasis({ loadMeans: 'each' }, external, station('perSide'))).toBe('perSide')
    expect(loadBasis({ loadMeans: 'each' }, external, station('perHand'))).toBe('each')
    expect(loadBasis({ loadMeans: 'total' }, external, station('machineSetting'))).toBe('setting')
    expect(loadBasis({ loadMeans: 'total' }, external, station('total', STACK))).toBe('stack')
    expect(loadBasis({ loadMeans: 'total' }, external, station('total', PLATES))).toBe('total')
    expect(loadBasis({ loadMeans: 'total' }, external, station('total'))).toBe('total')
    expect(loadBasis({ loadMeans: 'total' }, external, station('total', 'gone:model'))).toBe(
      'total',
    )
  })

  it("never contradicts the set's snapshot when the station was edited after logging", () => {
    // Logged as a total, then the station became per side: the set still counts as a total.
    expect(loadBasis({ loadMeans: 'total' }, external, station('perSide'))).toBe('total')
    expect(loadBasis({ loadMeans: 'each' }, external, station('machineSetting'))).toBe('each')
    expect(loadBasis({ loadMeans: 'each' }, external, station('total', STACK))).toBe('each')
  })

  it('assistance and added bodyweight load carry no basis', () => {
    expect(loadBasis({ loadMeans: 'total' }, { loadKind: 'assisted' }, null)).toBeNull()
    expect(loadBasis({ loadMeans: 'total' }, { loadKind: 'bodyweight' }, null)).toBeNull()
    // An exercise that is no longer known still reads from the set.
    expect(loadBasis({ loadMeans: 'each' }, undefined, null)).toBe('each')
  })
})

describe('loadLabelOf', () => {
  it('shows and speaks each basis', () => {
    expect(loadLabelOf(lb(185), 'total', 'lb')).toEqual({
      text: '185 lb total',
      words: '185 pounds total',
    })
    expect(loadLabelOf(lb(70), 'each', 'lb')).toEqual({
      text: '70 lb each',
      words: '70 pounds each',
    })
    expect(loadLabelOf(lb(90), 'perSide', 'lb')).toEqual({
      text: '90 lb per side',
      words: '90 pounds per side',
    })
    expect(loadLabelOf(lb(120), 'stack', 'lb')).toEqual({ text: 'Stack 120', words: 'stack 120' })
    expect(loadLabelOf(lb(7), 'setting', 'lb')).toEqual({ text: 'Setting 7', words: 'setting 7' })
  })

  it('a load with no basis is plain, and an empty one says so', () => {
    expect(loadLabelOf(lb(1), null, 'lb')).toEqual({ text: '1 lb', words: '1 pound' })
    expect(loadLabelOf({ value: 82.5, unit: 'kg' }, null, 'kg')).toEqual({
      text: '82.5 kg',
      words: '82.5 kilograms',
    })
    expect(loadLabelOf(null, 'each', 'kg')).toEqual({ text: 'No weight', words: 'weight not set' })
  })

  it('converts a weight to the display unit, but never a stack or setting number', () => {
    expect(loadLabelOf({ value: 100, unit: 'kg' }, 'total', 'lb').text).toBe('220.5 lb total')
    expect(loadLabelOf({ value: 120, unit: 'lb' }, 'stack', 'kg').text).toBe('Stack 120')
    expect(loadLabelOf({ value: 7, unit: 'lb' }, 'setting', 'kg').text).toBe('Setting 7')
  })
})

describe('loadLabel', () => {
  it('labels a set from its exercise and station', () => {
    expect(
      loadLabel({ load: lb(90), loadMeans: 'each' }, external, station('perSide'), 'lb').text,
    ).toBe('90 lb per side')
    expect(loadLabel({ load: lb(185), loadMeans: 'total' }, external, null, 'lb').text).toBe(
      '185 lb total',
    )
    expect(
      loadLabel({ load: lb(30), loadMeans: 'total' }, { loadKind: 'assisted' }, null, 'lb'),
    ).toEqual({ text: '30 lb', words: '30 pounds' })
  })
})

describe('displayLoad', () => {
  it('keeps a load in its unit and rounds a converted one to 0.1', () => {
    expect(displayLoad(lb(45), 'lb')).toEqual(lb(45))
    expect(displayLoad({ value: 20, unit: 'kg' }, 'lb')).toEqual(lb(44.1))
    expect(displayLoad(null, 'kg')).toBeNull()
  })
})
