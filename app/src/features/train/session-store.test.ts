import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSessionStore } from './session-store.ts'

const draft = (setId: string, workoutId = 'w1') => ({
  setId,
  workoutId,
  load: { value: 62.5, unit: 'kg' as const },
  reps: 8,
  rir: null,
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

  it('a draft keeps a picked RIR', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    store.saveDraft({ ...draft('s1'), rir: 0 })
    expect(store.draft('s1')?.rir).toBe(0)
  })

  it('an older drafts table without RIR is upgraded in place and keeps its drafts', () => {
    const db = nodeSqlDb(':memory:')
    db.exec(`CREATE TABLE local_drafts (
      set_id TEXT PRIMARY KEY, workout_id TEXT NOT NULL, load_value REAL, load_unit TEXT,
      reps INTEGER, not_saved INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
    db.run(
      'INSERT INTO local_drafts VALUES (?, ?, ?, ?, ?, ?, ?)',
      's1',
      'w1',
      62.5,
      'kg',
      8,
      0,
      1000,
    )
    const store = createSessionStore(db)
    expect(store.draft('s1')).toEqual(draft('s1'))
    store.saveDraft({ ...draft('s1'), rir: 3 })
    expect(createSessionStore(db).draft('s1')?.rir).toBe(3)
  })

  it('swap records are per set: first source wins, cleared per set and with the session', () => {
    const db = nodeSqlDb(':memory:')
    const store = createSessionStore(db)
    expect(store.recordSwap('w1', ['s1', 's2'], 'A')).toEqual(['s1', 's2'])
    // A second swap of s2 keeps its first source; only the new set is recorded.
    expect(store.recordSwap('w1', ['s2', 's3'], 'B')).toEqual(['s3'])
    expect(['s1', 's2', 's3', 's4'].map((id) => store.swappedFrom(id))).toEqual([
      'A',
      'A',
      'B',
      null,
    ])
    store.clearSwaps(['s3'])
    expect(createSessionStore(db).swappedFrom('s3')).toBeNull()
    store.dropSession('w1')
    expect(store.swappedFrom('s1')).toBeNull()
  })

  it('set blocks are kept per session, overwritten per set and dropped with the session', () => {
    const db = nodeSqlDb(':memory:')
    const store = createSessionStore(db)
    store.assignBlocks('w1', [
      ['s1', 'b1'],
      ['s2', 'b1'],
      ['s3', 'b3'],
    ])
    store.assignBlocks('w1', [['s2', 'b3']])
    store.assignBlocks('w2', [['t1', 'c1']])
    expect(Object.fromEntries(createSessionStore(db).setBlocks('w1'))).toEqual({
      s1: 'b1',
      s2: 'b3',
      s3: 'b3',
    })
    store.dropSession('w1')
    expect(store.setBlocks('w1').size).toBe(0)
    expect(store.setBlocks('w2').get('t1')).toBe('c1')
  })

  it('finishing keeps the block records; dropping the session forgets everything else', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    store.assignBlocks('w1', [['s1', 'b1']])
    store.saveDraft(draft('s1'))
    store.recordSwap('w1', ['s1'], 'A')
    store.dropSession('w1', { keepBlocks: true })
    expect(store.setBlocks('w1').get('s1')).toBe('b1')
    expect(store.draftsFor('w1')).toEqual([])
    expect(store.swappedFrom('s1')).toBeNull()
  })

  it('lists a session swap records and every workout it holds anything for', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    store.recordSwap('w1', ['s1', 's2'], 'A')
    store.saveDraft(draft('s9', 'w2'))
    store.assignBlocks('w3', [['t1', 't1']])
    store.setLayout('w4', 'focus')
    expect(store.swapsFor('w1')).toEqual([
      ['s1', 'A'],
      ['s2', 'A'],
    ])
    expect(store.workoutIds().sort()).toEqual(['w1', 'w2', 'w3', 'w4'])
  })

  it('a v2 store drops its per-exercise swap table on upgrade', () => {
    const db = nodeSqlDb(':memory:')
    db.exec('CREATE TABLE local_store_version (version INTEGER NOT NULL)')
    db.run('INSERT INTO local_store_version (version) VALUES (2)')
    db.exec(`CREATE TABLE local_session_swaps (workout_id TEXT NOT NULL, exercise_id TEXT NOT NULL,
      from_exercise_id TEXT NOT NULL, PRIMARY KEY (workout_id, exercise_id))`)
    createSessionStore(db)
    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((t) => t.name)
    expect(tables).toContain('local_set_swaps')
    expect(tables).not.toContain('local_session_swaps')
    expect(db.get<{ version: number }>('SELECT version FROM local_store_version')?.version).toBe(3)
  })

  it('a second store over the same database sees the same state', () => {
    const db = nodeSqlDb(':memory:')
    createSessionStore(db).saveDraft(draft('s1'))
    expect(createSessionStore(db).draft('s1')).toEqual(draft('s1'))
  })

  it('keeps one rest per session, running or paused, and a second store sees it', () => {
    const db = nodeSqlDb(':memory:')
    const store = createSessionStore(db)
    expect(store.rest('w1')).toBeNull()
    const running = { workoutId: 'w1', setId: 's1', deadlineMs: 90_000, pausedRemainingMs: null }
    store.saveRest(running)
    expect(createSessionStore(db).rest('w1')).toEqual(running)
    const paused = { workoutId: 'w1', setId: 's2', deadlineMs: null, pausedRemainingMs: 30_000 }
    store.saveRest(paused)
    expect(store.rest('w1')).toEqual(paused)
    store.clearRest('w1')
    expect(store.rest('w1')).toBeNull()
  })

  it('a session flag is set once and dropped with the session, with its rest', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    expect(store.flag('w1', 'alerts-off-shown')).toBe(false)
    store.setFlag('w1', 'alerts-off-shown')
    store.setFlag('w1', 'alerts-off-shown')
    expect(store.flag('w1', 'alerts-off-shown')).toBe(true)
    expect(store.flag('w2', 'alerts-off-shown')).toBe(false)
    store.saveRest({ workoutId: 'w1', setId: 's1', deadlineMs: 1, pausedRemainingMs: null })
    store.dropSession('w1')
    expect(store.flag('w1', 'alerts-off-shown')).toBe(false)
    expect(store.rest('w1')).toBeNull()
  })
})
