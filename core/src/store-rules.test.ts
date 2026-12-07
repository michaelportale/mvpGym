import { describe, expect, it } from 'vitest'
import {
  createTrainingTx,
  type RowBackend,
  type RowState,
  TrainingStoreError,
} from './store-rules.ts'
import type { TrainingRow, TrainingTable } from './training-mutations.ts'

function memoryBackend(visibleExercises: Set<string> = new Set()) {
  const rows = new Map<string, RowState>()
  const changes: Array<[TrainingTable, string, 'put' | 'delete']> = []
  const key = (table: TrainingTable, id: string) => `${table}:${id}`
  const backend: RowBackend = {
    get: (table, id) => rows.get(key(table, id)),
    list: (table) =>
      [...rows.entries()]
        .filter(([k, s]) => k.startsWith(`${table}:`) && s.deletedAt === null)
        .map(([, s]) => s.row),
    exerciseVisible: (id) => visibleExercises.has(id),
    insert: (table, row) => {
      rows.set(key(table, row.id), { row, deletedAt: null })
    },
    write: (table, row) => {
      const state = rows.get(key(table, row.id))
      rows.set(key(table, row.id), { row, deletedAt: state?.deletedAt ?? null })
    },
    softDelete: (table, id, deletedAt) => {
      const state = rows.get(key(table, id))
      if (state) rows.set(key(table, id), { row: state.row, deletedAt })
    },
    liveChildIds: (table, parentId) => {
      const parent = table === 'sets' ? 'workoutId' : 'routineId'
      return backend
        .list(table)
        .filter((row) => row[parent] === parentId)
        .sort(
          (a, b) =>
            Number(a.position) - Number(b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .map((row) => row.id)
    },
    recordChange: (table, id, op) => {
      changes.push([table, id, op])
    },
  }
  return { backend, changes }
}

const NOW = '2026-01-01T00:00:00.000Z'
const workout = (id: string): TrainingRow => ({ id, startedAt: NOW })
const set = (id: string, workoutId: string, position: number, exerciseId = 'ex1'): TrainingRow => ({
  id,
  workoutId,
  exerciseId,
  position,
})

function codeOf(fn: () => void): string | undefined {
  try {
    fn()
  } catch (error) {
    if (error instanceof TrainingStoreError) return error.code
    throw error
  }
  return undefined
}

describe('createTrainingTx', () => {
  it('create twice throws id_taken even after delete', () => {
    const { backend } = memoryBackend()
    const tx = createTrainingTx(backend, NOW)
    tx.create('workouts', workout('w1'))
    tx.remove('workouts', 'w1')
    expect(() => tx.create('workouts', workout('w1'))).toThrow(TrainingStoreError)
    expect(codeOf(() => tx.create('workouts', workout('w1')))).toBe('id_taken')
  })

  it('logSet into missing workout throws row_not_found', () => {
    const { backend } = memoryBackend(new Set(['ex1']))
    const tx = createTrainingTx(backend, NOW)
    expect(codeOf(() => tx.create('sets', set('s1', 'nope', 0)))).toBe('row_not_found')
  })

  it('remove workout tombstones live sets in position order then the workout', () => {
    const { backend, changes } = memoryBackend(new Set(['ex1']))
    const tx = createTrainingTx(backend, NOW)
    tx.create('workouts', workout('w'))
    tx.create('sets', set('s2', 'w', 1))
    tx.create('sets', set('s1', 'w', 0))
    changes.length = 0
    tx.remove('workouts', 'w')
    expect(changes).toEqual([
      ['sets', 's1', 'delete'],
      ['sets', 's2', 'delete'],
      ['workouts', 'w', 'delete'],
    ])
    expect(backend.get('sets', 's1')?.deletedAt).toBe(NOW)
    expect(backend.get('workouts', 'w')?.deletedAt).toBe(NOW)
    expect(codeOf(() => tx.read('workouts', 'w'))).toBe('row_not_found')
  })

  it('update keeps an archived exercise if exerciseId unchanged', () => {
    const visible = new Set(['ex1'])
    const { backend } = memoryBackend(visible)
    const tx = createTrainingTx(backend, NOW)
    tx.create('workouts', workout('w'))
    tx.create('sets', set('s1', 'w', 0))
    visible.delete('ex1')
    expect(() => tx.update('sets', { ...set('s1', 'w', 0), reps: 5 })).not.toThrow()
    expect(codeOf(() => tx.update('sets', set('s1', 'w', 0, 'ex2')))).toBe('row_not_found')
  })

  it('refuses a supplement named like a live one, ignoring case and spaces', () => {
    const { backend } = memoryBackend()
    const tx = createTrainingTx(backend, NOW)
    tx.create('supplements', { id: 'a', name: 'Creatine' })
    expect(codeOf(() => tx.create('supplements', { id: 'b', name: '  creatine ' }))).toBe(
      'duplicate_name',
    )
    tx.create('supplements', { id: 'c', name: 'Fish oil' })
    expect(codeOf(() => tx.update('supplements', { id: 'c', name: 'CREATINE' }))).toBe(
      'duplicate_name',
    )
    // Keeping or recasing its own name is fine; a removed supplement frees its name.
    expect(codeOf(() => tx.update('supplements', { id: 'a', name: 'creatine' }))).toBeUndefined()
    tx.remove('supplements', 'a')
    expect(codeOf(() => tx.create('supplements', { id: 'd', name: 'Creatine' }))).toBeUndefined()
  })

  it('treats composed and decomposed accents as the same supplement name', () => {
    const { backend } = memoryBackend()
    const tx = createTrainingTx(backend, NOW)
    tx.create('supplements', { id: 'a', name: 'Cr\u00e9atine' })
    expect(codeOf(() => tx.create('supplements', { id: 'b', name: 'Cre\u0301atine' }))).toBe(
      'duplicate_name',
    )
  })
})
