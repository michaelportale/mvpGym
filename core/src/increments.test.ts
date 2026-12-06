import { describe, expect, it } from 'vitest'
import type { Exercise, Muscle } from './exercise.ts'
import { defaultBar, defaultStep, muscleGroup } from './increments.ts'
import { stubRegister } from './testing/register.ts'

const mk = (primary: Muscle[], equipment: Exercise['equipment'] = 'barbell'): Exercise => ({
  id: 'x',
  name: 'x',
  equipment,
  primary,
  secondary: [],
  mechanic: null,
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
})

describe('muscleGroup', () => {
  it.each([
    [['chest'], 'chest'],
    [['lats'], 'back'],
    [['traps', 'chest'], 'back'],
    [['shoulders'], 'shoulders'],
    [['forearms'], 'arms'],
    [['abductors'], 'legs'],
    [['abs'], 'core'],
    [['neck'], 'neck'],
    [[], null],
  ] as [Muscle[], string | null][])('%j is %s', (primary, group) => {
    expect(muscleGroup(mk(primary))).toBe(group)
  })
})

describe('defaultStep', () => {
  it('legs and back default to the larger step', () => {
    expect(defaultStep(mk(['quads']), 'kg')).toEqual({ value: 5, unit: 'kg' })
    expect(defaultStep(mk(['middle_back']), 'lb')).toEqual({ value: 10, unit: 'lb' })
    expect(defaultStep(mk(['chest']), 'kg')).toEqual({ value: 2.5, unit: 'kg' })
    expect(defaultStep(mk(['biceps']), 'lb')).toEqual({ value: 5, unit: 'lb' })
    expect(defaultStep(mk([]), 'lb')).toEqual({ value: 5, unit: 'lb' })
  })

  it('reads its numbers from the register', () => {
    const register = stubRegister('load-increments', 'kgStep', 1)
    expect(defaultStep(mk(['chest']), 'kg', register)).toEqual({ value: 1, unit: 'kg' })
  })
})

describe('defaultBar', () => {
  it('is 20 kg or 45 lb for a barbell and null otherwise', () => {
    expect(defaultBar(mk(['chest']), 'kg')).toBe(20)
    expect(defaultBar(mk(['chest']), 'lb')).toBe(45)
    expect(defaultBar(mk(['chest'], 'dumbbell'), 'kg')).toBeNull()
    expect(defaultBar(mk(['chest'], 'ez_bar'), 'kg')).toBeNull()
  })
})
