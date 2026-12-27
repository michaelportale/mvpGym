import { describe, expect, it } from 'vitest'
import { exerciseById } from './catalogue.ts'
import { STARTERS } from './starters.ts'

describe('starters', () => {
  it('lists six in order, with unique ids', () => {
    expect(STARTERS.map((s) => s.name)).toEqual([
      'Push',
      'Pull',
      'Legs',
      'Upper',
      'Lower',
      'Full body',
    ])
    expect(new Set(STARTERS.map((s) => s.id)).size).toBe(6)
  })

  it.each(STARTERS)('$name uses catalogue exercises, each once', ({ exerciseIds }) => {
    expect(exerciseIds.length).toBeGreaterThan(0)
    expect(exerciseIds.filter((id) => exerciseById(id) === undefined)).toEqual([])
    expect(new Set(exerciseIds).size).toBe(exerciseIds.length)
  })
})
