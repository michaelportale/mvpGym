import { describe, expect, it } from 'vitest'
import { replacementRows, toggleExcluded } from './replacement-model.ts'
import { BENCH, newId, onDb } from './train-fixtures.ts'

describe('replacement list (§10)', () => {
  it('ranks same movement first and says why, never calling a fly equivalent', () => {
    const { engine } = onDb()
    const rows = replacementRows(engine.view(), BENCH, [])
    const press = rows.find((r) => r.exerciseId === 'Dumbbell_Bench_Press')
    const fly = rows.find((r) => r.exerciseId === 'Dumbbell_Flyes')
    expect(press?.tier).toBe(1)
    expect(press?.reasons).toEqual([
      'Same movement (horizontal push).',
      'Same main muscle (chest).',
    ])
    expect(fly?.tier).toBe(2)
    expect(fly?.reasons[0]).toBe(
      'Related movement: chest fly, not a like-for-like swap for horizontal push.',
    )
    expect(rows.indexOf(press as never)).toBeLessThan(rows.indexOf(fly as never))
    // No shared main muscle: never listed.
    expect(rows.some((r) => r.exerciseId === 'Barbell_Full_Squat')).toBe(false)
  })

  it('an excluded station drops a machine reachable only there and labels one still open', () => {
    const { engine } = onDb()
    const station = (name: string) => {
      const id = newId()
      engine.mutate('createStation', {
        id,
        name,
        maker: null,
        model: null,
        equipment: 'machine',
        exerciseIds: ['Leverage_Chest_Press'],
        loadConvention: 'total',
      })
      return id
    }
    const a = station('Chest press A')
    const b = station('Chest press B')
    const shown = (excluded: string[]) =>
      replacementRows(engine.view(), BENCH, excluded).find(
        (r) => r.exerciseId === 'Leverage_Chest_Press',
      )
    expect(shown([])?.station).toBe('At Chest press A')
    expect(shown(toggleExcluded([], a))?.station).toBe('At Chest press B')
    expect(shown([a, b])).toBeUndefined()
    expect(toggleExcluded([a], a)).toEqual([])
  })
})
