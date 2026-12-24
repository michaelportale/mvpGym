import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { listAudit, pruneAudit, recordAudit } from './audit.ts'
import { createAuth } from './auth.ts'
import { migrate } from './db.ts'
import { createTokens } from './tokens.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-01T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const uid = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
let db: DatabaseSync

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  migrate(db)
  const user = db.prepare(
    'INSERT INTO users (id, login, display_name, unit, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  user.run(uid(1), 'first', 'First', 'kg', iso(NOW))
  user.run(uid(2), 'second', 'Second', 'kg', iso(NOW))
})
afterEach(() => db.close())

const seqs = () =>
  db
    .prepare('SELECT seq FROM audit_events ORDER BY seq')
    .all()
    .map(({ seq }) => Number(seq))

it('prune keeps seq monotonic and records the prune', () => {
  for (let i = 0; i < 5; i++) recordAudit(db, iso(NOW - 100 * DAY + i), uid(1), 'login.ok')
  for (let i = 0; i < 5; i++) recordAudit(db, iso(NOW + i), uid(1), 'logout')
  expect(pruneAudit(db, iso(NOW + DAY), { maxAgeDays: 90, maxEvents: 3 })).toBe(7)
  expect(seqs()).toEqual([8, 9, 10, 11])
  expect(listAudit(db, null, 1)).toEqual([
    { seq: 11, at: iso(NOW + DAY), userId: null, kind: 'pruned', detail: { count: 7 } },
  ])
  // Numbers are never reused, even after the newest rows go.
  db.exec('DELETE FROM audit_events')
  recordAudit(db, iso(NOW + DAY), uid(2), 'login.ok')
  expect(seqs()).toEqual([12])
  expect(pruneAudit(db, iso(NOW + DAY))).toBe(0)
  expect(seqs()).toEqual([12])
})

it('a flood of failed logins with no account cannot push an account’s events out', () => {
  recordAudit(db, iso(NOW), uid(1), 'token.created')
  recordAudit(db, iso(NOW), uid(1), 'login.ok')
  for (let i = 0; i < 20; i++) recordAudit(db, iso(NOW + i), null, 'login.failed')
  pruneAudit(db, iso(NOW + DAY), { maxAgeDays: 90, maxEvents: 5 })
  expect(listAudit(db, uid(1), 10).map(({ kind }) => kind)).toEqual(['login.ok', 'token.created'])
  const failed = listAudit(db, null, 100).filter(({ kind }) => kind === 'login.failed')
  expect(failed).toHaveLength(5)
})

it('failed logins against an account cannot push its other events out', () => {
  recordAudit(db, iso(NOW), uid(1), 'token.created')
  for (let i = 0; i < 20; i++) recordAudit(db, iso(NOW + i), uid(1), 'login.failed')
  pruneAudit(db, iso(NOW + DAY), { maxAgeDays: 90, maxEvents: 5 })
  const kinds = listAudit(db, uid(1), 100).map(({ kind }) => kind)
  expect(kinds).toContain('token.created')
  expect(kinds.filter((kind) => kind === 'login.failed')).toHaveLength(5)
})

it('applies retention on its own as events accumulate', () => {
  for (let i = 0; i < 255; i++) recordAudit(db, iso(NOW - 200 * DAY), null, 'login.failed')
  expect(seqs()).toHaveLength(255)
  recordAudit(db, iso(NOW), null, 'login.failed')
  expect(seqs()).toEqual([256, 257])
  expect(listAudit(db, null, 1)[0]).toMatchObject({ kind: 'pruned', detail: { count: 255 } })
})

it('lists one account only, newest first', () => {
  recordAudit(db, iso(NOW), uid(1), 'login.ok')
  recordAudit(db, iso(NOW), uid(2), 'login.ok')
  recordAudit(db, iso(NOW), uid(1), 'logout')
  expect(listAudit(db, uid(1), 10).map(({ seq, kind }) => [seq, kind])).toEqual([
    [3, 'logout'],
    [1, 'login.ok'],
  ])
})

it('last_used_at updates at most once per minute', () => {
  let time = NOW
  const auth = createAuth(db, () => time)
  const owner = auth.authenticate(auth.issueSession(uid(1), 'Phone').token)
  const { id, token } = createTokens(db, () => time).create(owner, {
    name: 'agent',
    scopes: ['training:read'],
    expiresInDays: 30,
  })
  const lastUsed = () =>
    db.prepare('SELECT last_used_at FROM api_tokens WHERE id = ?').get(id)?.last_used_at
  expect(lastUsed()).toBeNull()
  expect(auth.authenticate(token)).toEqual({
    kind: 'token',
    userId: uid(1),
    tokenId: id,
    scopes: ['training:read'],
  })
  expect(lastUsed()).toBe(iso(NOW))
  time += 59_999
  auth.authenticate(token)
  expect(lastUsed()).toBe(iso(NOW))
  time += 1
  auth.authenticate(token)
  expect(lastUsed()).toBe(iso(time))
  time = NOW + 30 * DAY
  expect(() => auth.authenticate(token)).toThrow(
    expect.objectContaining({ status: 401, code: 'unauthorized' }),
  )
})
