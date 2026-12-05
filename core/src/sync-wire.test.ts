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

it('tolerates extra fields on response envelopes and receipts', () => {
  const push = { historyId: 'h1', receipts: [{ id, appliedSeq: 3, result: { id } }] }
  expect(pushResponseSchema.parse(push)).toEqual(push)
  expect(pushResponseSchema.safeParse({ ...push, extra: 1 }).success).toBe(true)
  const receipt = { id, appliedSeq: 3, result: { id }, extra: 1 }
  expect(pushResponseSchema.safeParse({ ...push, receipts: [receipt] }).success).toBe(true)
  const pull = {
    historyId: 'h1',
    cursor: 1,
    hasMore: false,
    changes: [{ id, op: 'put', table: 'sets', row: { id } }],
  }
  expect(pullResponseSchema.parse(pull)).toEqual(pull)
  expect(pullResponseSchema.safeParse({ ...pull, extra: 1 }).success).toBe(true)
})

it.each([undefined, null, '', 17])(
  'rejects invalid history id %s on both response envelopes',
  (historyId) => {
    expect(pushResponseSchema.safeParse({ historyId, receipts: [] }).success).toBe(false)
    expect(
      pullResponseSchema.safeParse({ historyId, cursor: 0, hasMore: false, changes: [] }).success,
    ).toBe(false)
  },
)

it('still rejects an unknown change op or table inside a pull page', () => {
  const page = (change: unknown) => ({
    historyId: 'h1',
    cursor: 1,
    hasMore: false,
    changes: [change],
  })
  expect(
    pullResponseSchema.safeParse(page({ id, op: 'upsert', table: 'sets', row: { id } })).success,
  ).toBe(false)
  expect(
    pullResponseSchema.safeParse(page({ id, op: 'put', table: 'friends', row: { id } })).success,
  ).toBe(false)
  expect(
    pullResponseSchema.safeParse(page({ id, op: 'put', table: 'sets', row: { id }, extra: 1 }))
      .success,
  ).toBe(false)
})

it('pins the batch and page limits', () => {
  expect(MAX_PUSH_BATCH).toBe(100)
  expect(MAX_PULL_PAGE).toBe(250)
})
