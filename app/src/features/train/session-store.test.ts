import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSessionStore } from './session-store.ts'

const draft = (setId: string, workoutId = 'w1') => ({
  setId,
  workoutId,
  load: { value: 62.5, unit: 'kg' as const },
  reps: 8,
  notSaved: false,
  updatedAtMs: 1000,
})

describe('session store (device-local, never synced)', () => {
  it('saves, replaces, reads and clears drafts by set', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    store.saveDraft(draft('s1'))
    store.saveDraft({ ...draft('s1'), reps: 6, notSaved: true })
    store.saveDraft({ ...draft('s2'), load: null, reps: null })
    store.saveDraft(draft('s3', 'w2'))
    expect(store.draft('s1')).toEqual({ ...draft('s1'), reps: 6, notSaved: true })
    expect(store.draftsFor('w1').map((d) => d.setId)).toEqual(['s1', 's2'])
    expect(store.draft('s2')).toMatchObject({ load: null, reps: null })
    store.clearDraft('s1')
    expect(store.draft('s1')).toBeNull()
  })

  it('keeps per-session ui state and drops a session with its drafts', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    expect(store.ui('w1')).toEqual({
      workoutId: 'w1',
      lastSeenMs: null,
      keypadSetId: null,
      resumedAtMs: null,
    })
    store.setUi({ workoutId: 'w1', lastSeenMs: 5, keypadSetId: 's1', resumedAtMs: 7 })
    store.saveDraft(draft('s1'))
    store.saveDraft(draft('s9', 'w2'))
    expect(store.ui('w1')).toEqual({
      workoutId: 'w1',
      lastSeenMs: 5,
      keypadSetId: 's1',
      resumedAtMs: 7,
    })
    store.dropSession('w1')
    expect(store.ui('w1').resumedAtMs).toBeNull()
    expect(store.draftsFor('w1')).toEqual([])
    expect(store.draftsFor('w2')).toHaveLength(1)
  })

  it('a second store over the same database sees the same state', () => {
    const db = nodeSqlDb(':memory:')
    createSessionStore(db).saveDraft(draft('s1'))
    expect(createSessionStore(db).draft('s1')).toEqual(draft('s1'))
  })
})
