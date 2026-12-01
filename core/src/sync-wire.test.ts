import { expect, it } from 'vitest'
import {
  changeSchema,
  MAX_PULL_PAGE,
  MAX_PUSH_BATCH,
  pullResponseSchema,
  pushResponseSchema,
} from './sync-wire.ts'

const id = '019adc00-0000-7000-8000-000000000001'
const deletedAt = '2026-11-30T12:00:00Z'

it('accepts put changes for every table', () => {
  for (const table of ['exercises', 'routines', 'routine_items', 'workouts', 'sets', 'settings']) {
    const change = { id, op: 'put', table, row: { id } }
    expect(changeSchema.parse(change)).toEqual(change)
  }
})

it('requires archivedRow on exercises and routines deletes', () => {
  for (const table of ['exercises', 'routines']) {
    const change = { id, op: 'delete', table, deletedAt, archivedRow: { id } }
    expect(changeSchema.parse(change)).toEqual(change)
    expect(() => changeSchema.parse({ id, op: 'delete', table, deletedAt })).toThrow()
  }
})

it('accepts plain deletes on the remaining tables and rejects archivedRow there', () => {
  for (const table of ['workouts', 'sets', 'routine_items', 'settings']) {
    const change = { id, op: 'delete', table, deletedAt }
    expect(changeSchema.parse(change)).toEqual(change)
    expect(() => changeSchema.parse({ ...change, archivedRow: {} })).toThrow()
  }
})

it('parses push receipts and pull pages strictly', () => {
  const push = { receipts: [{ id, appliedSeq: 3, result: { id } }] }
  expect(pushResponseSchema.parse(push)).toEqual(push)
  expect(() => pushResponseSchema.parse({ ...push, extra: 1 })).toThrow()
  const pull = {
    cursor: 1,
    hasMore: false,
    changes: [{ id, op: 'put', table: 'sets', row: { id } }],
  }
  expect(pullResponseSchema.parse(pull)).toEqual(pull)
  expect(() => pullResponseSchema.parse({ ...pull, extra: 1 })).toThrow()
})

it('pins the batch and page limits', () => {
  expect(MAX_PUSH_BATCH).toBe(100)
  expect(MAX_PULL_PAGE).toBe(250)
})
