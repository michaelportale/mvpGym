import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../server/src/app.ts'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase } from '../server/src/db.ts'

const PASSWORD = 'long enough private password'
const db = openDatabase(':memory:')
const dir = mkdtempSync(join(tmpdir(), 'gym-import-'))
const csv = join(dir, 'synthetic-strong.csv')
let server: Server
let url: string

// Synthetic data only.
writeFileSync(
  csv,
  `Date,Workout Name,Exercise Name,Set Order,Weight,Reps
2026-11-02 18:30:00,Push,Barbell Squat,1,100,5
2026-11-02 18:30:00,Push,Zercher Hold,2,60,3
2026-11-03 07:00:00,Pull,Pullups,1,0,8
`,
)

// Synthetic markdown notes: a session, a rest day, a weigh-in table and a dot folder to ignore.
const notes = join(dir, 'notes')
const mapFile = join(dir, 'map.json')
mkdirSync(join(notes, 'Training'), { recursive: true })
mkdirSync(join(notes, '.obsidian'), { recursive: true })
writeFileSync(
  join(notes, 'Training', 'Log - 2026-11-02 - Push Q.md'),
  `---
type: workout
date: 2026-11-02
timezone: Europe/Berlin
status: complete
load_unit: kg
source_session_key: "2026-11-02-push-q"
---

## Actual warm-ups

| Exercise | Order | Load | Units / per-hand, per-side, or total | Actual reps |
| --- | --- | --- | --- | --- |
| Flat dumbbell bench | 1 | 10 | kg per hand | 10 |

## Actual working sets

| Exercise / variant | Set | Load | Units / load convention | Actual reps | Effort / form, if reported |
| --- | --- | --- | --- | --- | --- |
| Flat dumbbell bench | 1 | 24 | kg per hand | 8 | 2 RIR |
| Flat dumbbell bench | 2 | 24 | kg per hand | About 8 | Unreported |
| Cable lateral raise | 1 | 5 | kg setting per arm | 12 | Unreported |
| Zercher Hold | 1 | 40 | kg total | 5 | Unreported |
`,
)
writeFileSync(
  join(notes, 'Training', 'Log - 2026-11-03 - Rest Day.md'),
  '---\ntype: rest-day\ndate: 2026-11-03\nstatus: complete\n---\n',
)
writeFileSync(
  join(notes, 'Weigh Ins.md'),
  `---
type: measurements
---

| Date | Local time / timezone | Weight | Units |
| --- | --- | --- | --- |
| 2026-11-02 | 07:30; Europe/Berlin | 80.5 | kg |
`,
)
writeFileSync(join(notes, '.obsidian', 'ignored.md'), '# not a note\n')
writeFileSync(
  mapFile,
  JSON.stringify({
    'Flat dumbbell bench': 'Dumbbell_Bench_Press',
    'Cable lateral raise': { exerciseId: 'Cable_Seated_Lateral_Raise' },
  }),
)

beforeAll(async () => {
  await createAuth(db).provision({ login: 'alice', displayName: 'Alice', password: PASSWORD })
  await createAuth(db).provision({ login: 'bob', displayName: 'Bob', password: PASSWORD })
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  if (server) await new Promise<void>((ok, fail) => server.close((e) => (e ? fail(e) : ok())))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function run(args: string[], stdin: string) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, ['scripts/import-history.ts', ...args], {
      env: { ...process.env, TZ: 'America/New_York' },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('close', (code) => done({ code, out, err }))
    child.stdin.end(stdin)
  })
}

it('previews without writing, imports with --write, and a second import is all duplicates', async () => {
  const preview = await run([url, 'alice', 'strong', csv], `${PASSWORD}\n`)
  expect(preview).toMatchObject({ code: 0, err: '' })
  expect(preview.out).toContain('new 2, duplicate 0, conflict 0')
  expect(preview.out).toContain('create: Zercher Hold')
  expect(preview.out).toContain('preview only')

  const write = await run([url, 'alice', 'strong', csv, '--write'], `${PASSWORD}\n`)
  expect(write).toMatchObject({ code: 0, err: '' })
  expect(write.out).toContain('new 2, duplicate 0, conflict 0')
  expect(write.out).toContain('imported 2 workouts')

  const again = await run([url, 'alice', 'strong', csv, '--write'], `${PASSWORD}\n`)
  expect(again).toMatchObject({ code: 0, err: '' })
  expect(again.out).toContain('new 0, duplicate 2, conflict 0')
  expect(again.out).toContain('nothing to import')

  const rows = db.prepare('SELECT count(*) AS n FROM workouts').get() as { n: number }
  expect(rows.n).toBe(2)
  const started = db
    .prepare(
      "SELECT json_extract(body, '$.routineId') AS routineId, json_extract(body, '$.startedAt') AS startedAt FROM workouts ORDER BY startedAt",
    )
    .all()
  expect(started).toEqual([
    { routineId: null, startedAt: '2026-11-02T18:30:00-05:00' },
    { routineId: null, startedAt: '2026-11-03T07:00:00-05:00' },
  ])
})

it('rejects bad usage and a wrong password without echoing it', async () => {
  expect((await run([url], '')).code).toBe(1)
  const wrong = await run([url, 'alice', 'strong', csv], 'wrong password here\n')
  expect(wrong.code).toBe(1)
  expect(wrong.err).toBe('import failed: login\n')
})

const count = (table: string) =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n

it('markdown: a dry run reads no server and reports counts, skips and unmapped names', async () => {
  const dry = await run(['--markdown', notes, '--map', mapFile], '')
  expect(dry).toMatchObject({ code: 0, err: '' })
  expect(dry.out).toContain('files 3, sessions 1, sets 3, warm-ups 1, weigh-ins 1')
  expect(dry.out).toContain(
    'sessions: new 1, duplicate 0, conflict 0; weigh-ins: new 1, existing 0',
  )
  expect(dry.out).toContain(
    `skipped: ${join('Training', 'Log - 2026-11-02 - Push Q.md')}:21 unclear_reps (Flat dumbbell bench)`,
  )
  expect(dry.out).toContain(
    `skipped: ${join('Training', 'Log - 2026-11-03 - Rest Day.md')} not_workout`,
  )
  expect(dry.out).toContain('mapped: Flat dumbbell bench -> Dumbbell_Bench_Press')
  expect(dry.out).toContain('mapped: Cable lateral raise -> Cable_Seated_Lateral_Raise')
  expect(dry.out).toContain(
    '  check: notes say each load, Cable_Seated_Lateral_Raise records total',
  )
  expect(dry.out).toMatch(/unmapped: Zercher Hold/)
  expect(dry.out).not.toContain('ignored')
  expect(dry.out).toContain('dry run; nothing was written')
})

it('markdown: --apply imports once and a second run is a no-op', async () => {
  const before = { workouts: count('workouts'), sets: count('sets'), weighIns: count('weigh_ins') }
  const args = ['--markdown', notes, '--map', mapFile, '--apply', '--server', url, '--login', 'bob']
  const first = await run(args, `${PASSWORD}\n`)
  expect(first).toMatchObject({ code: 0, err: '' })
  expect(first.out).toContain('imported 1 workouts and 1 weigh-ins')
  expect(count('workouts') - before.workouts).toBe(1)
  expect(count('sets') - before.sets).toBe(4)
  expect(count('weigh_ins') - before.weighIns).toBe(1)
  const started = db
    .prepare(
      "SELECT json_extract(body, '$.startedAt') AS startedAt, json_extract(body, '$.name') AS name FROM workouts WHERE json_extract(body, '$.startedAt') LIKE '2026-11-02T12:%'",
    )
    .all()
  expect(started).toEqual([{ startedAt: '2026-11-02T12:00:00+01:00', name: 'Push Q' }])
  const weighIn = db
    .prepare("SELECT json_extract(body, '$.measuredAt') AS at FROM weigh_ins")
    .get() as { at: string }
  expect(weighIn.at).toBe('2026-11-02T07:30:00+01:00')

  const again = await run(args, `${PASSWORD}\n`)
  expect(again).toMatchObject({ code: 0, err: '' })
  expect(again.out).toContain(
    'sessions: new 0, duplicate 1, conflict 0; weigh-ins: new 0, existing 1',
  )
  expect(again.out).toContain('nothing to import')
  expect(count('workouts') - before.workouts).toBe(1)
})

it('markdown: rejects bad usage, a bad map and a password on a terminal-less wrong login', async () => {
  expect((await run(['--markdown'], '')).code).toBe(1)
  expect((await run(['--markdown', notes, '--apply'], '')).code).toBe(1)
  expect((await run(['--markdown', notes, '--server', url, '--login', 'bob'], '')).code).toBe(1)
  writeFileSync(join(dir, 'bad-map.json'), '["not", "an", "object"]')
  const badMap = await run(['--markdown', notes, '--map', join(dir, 'bad-map.json')], '')
  expect(badMap).toMatchObject({ code: 1, err: 'import failed: map\n' })
  const wrong = await run(
    ['--markdown', notes, '--apply', '--server', url, '--login', 'bob'],
    'wrong password here\n',
  )
  expect(wrong).toMatchObject({ code: 1, err: 'import failed: login\n' })
})
