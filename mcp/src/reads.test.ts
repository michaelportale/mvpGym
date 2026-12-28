import type { RowReader } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { scheduleNext7 } from './reads.ts'

const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const [PUSH, PULL, LEGS] = [id(1), id(2), id(3)]
const clock = { now: Date.parse('2026-12-08T18:00:00Z'), utcOffsetMinutes: 0 }
const trained = (n: number, routineId: string, day: string) => ({
  id: id(n),
  routineId,
  startedAt: `${day}T10:00:00Z`,
  endedAt: `${day}T11:00:00Z`,
  name: null,
  note: null,
  rpe: null,
})
const tables: Record<string, Record<string, unknown>[]> = {
  routines: [
    { id: PUSH, name: 'Push', note: null },
    { id: PULL, name: 'Pull', note: null },
    { id: LEGS, name: 'Legs', note: null },
  ],
  plan: [
    {
      id: id(9),
      mode: 'rotation',
      loop: { routineIds: [PUSH, PULL, LEGS], passStartedAt: '2026-12-07T00:00:00Z' },
      overrides: { '2026-12-07': PUSH, '2026-12-09': PULL, '2026-12-11': LEGS },
      adjustment: {
        acceptedAt: '2026-12-07T08:00:00Z',
        replacedOverrides: { '2026-12-07': null, '2026-12-09': null, '2026-12-11': null },
      },
    },
  ],
  workouts: [trained(20, PUSH, '2026-12-07'), trained(21, PULL, '2026-12-08')],
}
const view = {
  read: (table: string, rowId: string) => tables[table]?.find((row) => row.id === rowId),
  readArchived: (table: string, rowId: string) => tables[table]?.find((row) => row.id === rowId),
  list: (table: string) => tables[table] ?? [],
} as RowReader

describe('scheduleNext7', () => {
  it('lists no workout on a date it was trained ahead of, as its next session says', () => {
    const read = scheduleNext7(view, clock)
    expect(read.next).toMatchObject({ routineName: 'Legs', on: '2026-12-11' })
    expect(read.days.filter((d) => d.routineId !== null).map((d) => d.day)).toEqual(['2026-12-11'])
  })
})
