import {
  CATALOGUE,
  MUTATION_ERRORS,
  type PendingMutation,
  type RowReader,
  trainingMutations,
} from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { describeMutation, failureText, REPLAY_CODES } from './failure-text.ts'

const BENCH = CATALOGUE.find((e) => /bench press/i.test(e.name)) ?? CATALOGUE[0]
const W = '019adc00-0000-7000-8000-000000000001'
const S = '019adc00-0000-7000-8000-000000000002'

const view: RowReader = {
  read: () => undefined,
  readArchived: () => undefined,
  list: () => [],
}

const held = (name: PendingMutation['name'], args: unknown, error: string | null) => ({
  id: 'm1',
  name,
  args,
  state: 'quarantined' as const,
  appliedSeq: null,
  error,
})

/** Every code the server can send for one mutation, plus the phone's own replay codes. */
const ALL_CODES = [...Object.values(MUTATION_ERRORS).flat(), ...REPLAY_CODES]

describe('failureText', () => {
  it('failureText covers every server mutation error code', () => {
    const fallback = failureText(held('startWorkout', { id: W }, 'not_a_code'), view)
    for (const code of ALL_CODES) {
      const text = failureText(held('startWorkout', { id: W }, code), view)
      expect(text, code).not.toBe(fallback) // each code has its own words
    }
  })

  it('failureText never returns a raw code', () => {
    for (const code of [...ALL_CODES, 'weird_code_x', null]) {
      const text = failureText(held('logSet', { id: S }, code), view)
      if (code !== null) expect(text).not.toContain(code)
      expect(text).not.toMatch(/[a-z]+_[a-z]+/) // no snake_case identifiers
      expect(text).not.toContain('logSet')
    }
  })

  it('says a held supplement clashes with a name already on the list', () => {
    const args = { id: W, name: 'Creatine' }
    expect(failureText(held('createSupplement', args, 'duplicate_name'), view)).toBe(
      'New supplement: Creatine: that name is already on your list.',
    )
  })

  it('names a held set by its position, exercise, load and reps', () => {
    const args = {
      id: S,
      workoutId: W,
      position: 2,
      exerciseId: BENCH?.id,
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: null,
    }
    expect(failureText(held('logSet', args, 'row_not_found'), view)).toBe(
      `Set 3 of ${BENCH?.name}, 100 kg × 5: the server refused it (something it refers to was deleted).`,
    )
  })

  it('describes every training mutation in words', () => {
    for (const { name } of trainingMutations) {
      const text = describeMutation(held(name, {}, null), view)
      expect(text, name).not.toContain(name)
      expect(text.length).toBeGreaterThan(3)
    }
  })

  it('words a held schedule edit', () => {
    expect(failureText(held('editPlan', { id: W, patch: {} }, 'unknown_mutation'), view)).toBe(
      'Schedule change: this server does not know that kind of change (it may need an update).',
    )
  })

  it('reads own exercise names from the replica', () => {
    const own: RowReader = {
      ...view,
      readArchived: (table, id) =>
        table === 'exercises' && id === 'own-1' ? { id, name: 'Sled push' } : undefined,
    }
    const text = describeMutation(
      held('logSet', { id: S, position: 0, exerciseId: 'own-1', load: null, reps: 20 }, null),
      own,
    )
    expect(text).toBe('Set 1 of Sled push, 20 reps')
  })

  it('says why an approval made offline was refused', () => {
    const view = { read: () => undefined, readArchived: () => undefined, list: () => [] }
    const approval = { name: 'decideProposal' as const, args: { id: 'p', decision: 'approve' } }
    expect(failureText({ ...approval, error: 'invalid_input' }, view)).toBe(
      'Decision on a proposed change: it was too old, already answered, not allowed, or your data had changed since. Nothing was applied.',
    )
  })
})
