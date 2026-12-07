import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  login,
  uuidv7,
} from '../core/src/index.ts'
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
  // One account per scenario: sign-in allows 5 attempts per login per minute.
  for (const login of ['carol', 'dave', 'erin', 'frank', 'gina']) {
    await createAuth(db).provision({ login, displayName: login, password: PASSWORD })
  }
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
  expect(wrong.err).toBe('import failed: login: wrong login or password\n')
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
  expect(dry.out).toContain('the dry run cannot see the account')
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
  expect(wrong).toMatchObject({ code: 1, err: 'import failed: login: wrong login or password\n' })
})

/** A synthetic session note; `rows` are working-set rows of Load | Units | Actual reps. */
function sessionNote(opts: { date: string; key: string; zone?: string; rows: string[] }) {
  return `---
type: workout
date: ${opts.date}
timezone: ${opts.zone ?? 'America/New_York'}
status: complete
load_unit: lb
source_session_key: "${opts.key}"
---

## Actual working sets

| Exercise | Set | Load | Units | Actual reps |
| --- | --- | --- | --- | --- |
${opts.rows.join('\n')}
`
}

function notesDir(name: string, files: Record<string, string>): string {
  const root = join(dir, name)
  mkdirSync(root, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text)
  return root
}

const applyAs = (user: string, dirPath: string, ...extra: string[]) =>
  run(
    ['--markdown', dirPath, ...extra, '--apply', '--server', url, '--login', user],
    `${PASSWORD}\n`,
  )
const carol = (dirPath: string, ...extra: string[]) => applyAs('carol', dirPath, ...extra)

it('markdown: a session on a date that already has a workout is skipped unless allowed', async () => {
  const first = notesDir('same-day-a', {
    'A.md': sessionNote({
      date: '2026-03-02',
      key: 'k-a',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
  })
  const second = notesDir('same-day-b', {
    'B.md': sessionNote({
      date: '2026-03-02',
      key: 'k-b',
      rows: ['| Face Pull | 1 | 25 | lb | 10 |'],
    }),
  })
  expect((await carol(first)).out).toContain('imported 1 workouts')
  const before = count('workouts')
  const skipped = await carol(second)
  expect(skipped).toMatchObject({ code: 0, err: '' })
  expect(skipped.out).toMatch(
    /same-day: B\.md 2026-03-02 skipped: the account already has workout \S+ that day/,
  )
  expect(skipped.out).toContain('nothing to import')
  expect(count('workouts')).toBe(before)
  // Rerunning the first note is a duplicate, not a same-day clash.
  const again = await carol(first)
  expect(again.out).not.toContain('same-day:')
  expect(again.out).toContain('sessions: new 0, duplicate 1')

  const allowed = await carol(second, '--allow-same-day')
  expect(allowed).toMatchObject({ code: 0, err: '' })
  expect(allowed.out).toContain('imported 1 workouts')
  expect(count('workouts')).toBe(before + 1)
})

it('markdown: offsets follow each item zone and wall time across a DST change', async () => {
  const dst = notesDir('dst', {
    'Mar.md': sessionNote({
      date: '2026-03-07',
      key: 'k-mar',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
    'Tokyo.md': sessionNote({
      date: '2026-03-08',
      key: 'k-tokyo',
      zone: 'Asia/Tokyo',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
    'Weigh.md': `---
type: measurements
---

| Date | Local time / timezone | Weight | Units |
| --- | --- | --- | --- |
| 2026-03-08 | 01:30; America/New_York | 80 | kg |
| 2026-03-09 | 03:30; America/New_York | 80 | kg |
`,
  })
  const result = await applyAs('dave', dst)
  expect(result).toMatchObject({ code: 0, err: '' })
  const started = db
    .prepare(
      "SELECT json_extract(body, '$.startedAt') AS at FROM workouts WHERE json_extract(body, '$.startedAt') IN ('2026-03-07T12:00:00-05:00', '2026-03-08T12:00:00+09:00')",
    )
    .all()
  expect(started).toHaveLength(2)
  const measured = db
    .prepare("SELECT json_extract(body, '$.measuredAt') AS at FROM weigh_ins")
    .all()
    .map((r) => (r as { at: string }).at)
  expect(measured).toContain('2026-03-08T01:30:00-05:00')
  expect(measured).toContain('2026-03-09T03:30:00-04:00')
})

it('markdown: a map with sameAs works and an unknown id is refused under --apply', async () => {
  const odd = notesDir('same-as', {
    'S.md': sessionNote({
      date: '2026-02-02',
      key: 'k-s',
      rows: ['| Odd Lift | 1 | 20 | lb | 12 |', '| Odd lift variant | 1 | 20 | lb | 10 |'],
    }),
  })
  const sameAs = join(dir, 'same-as.json')
  writeFileSync(sameAs, JSON.stringify({ 'Odd lift variant': { sameAs: 'Odd Lift' } }))
  const dry = await run(['--markdown', odd, '--map', sameAs], '')
  expect(dry.out).toContain('same as: Odd lift variant -> Odd Lift')
  expect(dry.out).toContain('unmapped: Odd Lift')

  const unknown = join(dir, 'unknown.json')
  writeFileSync(unknown, JSON.stringify({ 'Odd Lift': 'No_Such_Exercise' }))
  const before = count('workouts')
  const refused = await applyAs('erin', odd, '--map', unknown)
  expect(refused).toMatchObject({ code: 1, err: 'import failed: map\n' })
  expect(refused.out).toContain('map: unknown exercise id for Odd Lift: No_Such_Exercise')
  expect(count('workouts')).toBe(before)
})

/** A proxy in front of the server that answers 503 to the `failAt`-th push request. */
async function failingProxy(failAt: number): Promise<{ url: string; close: () => Promise<void> }> {
  let pushes = 0
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (req.url?.startsWith('/v1/sync/push') && ++pushes === failAt) {
      res.writeHead(503).end()
      return
    }
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string' && k !== 'host' && k !== 'content-length') headers[k] = v
    }
    const upstream = await fetch(`${url}${req.url}`, {
      method: req.method ?? 'GET',
      headers,
      ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
    })
    const body = Buffer.from(await upstream.arrayBuffer())
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
    })
    res.end(body)
  })
  await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok))
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    close: () => new Promise<void>((ok) => proxy.close(() => ok())),
  }
}

it('markdown: each workout is written whole; a failed push leaves no half workout', async () => {
  const proxy = await failingProxy(2)
  const proxyUrl = proxy.url
  const partial = notesDir('partial', {
    '1.md': sessionNote({
      date: '2026-01-05',
      key: 'k-p1',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |', '| Face Pull | 2 | 20 | lb | 11 |'],
    }),
    '2.md': sessionNote({
      date: '2026-01-06',
      key: 'k-p2',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |', '| Face Pull | 2 | 20 | lb | 11 |'],
    }),
  })
  const before = { workouts: count('workouts'), sets: count('sets') }
  try {
    const failed = await run(
      ['--markdown', partial, '--apply', '--server', proxyUrl, '--login', 'erin'],
      `${PASSWORD}\n`,
    )
    expect(failed).toMatchObject({ code: 1, err: 'import failed: sync\n' })
  } finally {
    await proxy.close()
  }
  expect(count('workouts') - before.workouts).toBe(1)
  expect(count('sets') - before.sets).toBe(2)

  const rerun = await applyAs('erin', partial)
  expect(rerun).toMatchObject({ code: 0, err: '' })
  expect(rerun.out).toContain('sessions: new 1, duplicate 1, conflict 0')
  expect(count('workouts') - before.workouts).toBe(2)
  expect(count('sets') - before.sets).toBe(4)
})

it('login failures say why: an unreachable server', async () => {
  const closed = createServer()
  await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok))
  const port = (closed.address() as AddressInfo).port
  await new Promise<void>((ok) => closed.close(() => ok()))
  const result = await run(
    ['--markdown', notes, '--apply', '--server', `http://127.0.0.1:${port}`, '--login', 'bob'],
    `${PASSWORD}\n`,
  )
  expect(result).toMatchObject({
    code: 1,
    err: 'import failed: login: could not reach the server\n',
  })
})

it('markdown: same-day uses the local day of a Z-stamped workout', async () => {
  // An evening workout in New York, stored with a Z stamp that falls on the next UTC day.
  const session = await login({
    baseUrl: url,
    fetch,
    login: 'frank',
    password: PASSWORD,
    device: 'test',
  })
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({ baseUrl: url, token: () => session.token, fetch }),
    now: () => Date.now(),
    random: () => randomBytes(10),
  })
  engine.bindUser(session.userId)
  engine.mutate('startWorkout', {
    id: uuidv7(Date.parse('2026-04-07T01:00:00Z'), randomBytes(10)),
    routineId: null,
    startedAt: '2026-04-07T01:00:00Z',
    endedAt: '2026-04-07T02:00:00Z',
    name: null,
    note: null,
  })
  expect((await engine.sync()).outcome).toBe('synced')

  const evening = notesDir('z-evening', {
    'Apr6.md': sessionNote({
      date: '2026-04-06',
      key: 'k-apr6',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
    'Apr7.md': sessionNote({
      date: '2026-04-07',
      key: 'k-apr7',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
  })
  const result = await applyAs('frank', evening)
  expect(result).toMatchObject({ code: 0, err: '' })
  expect(result.out).toMatch(/same-day: Apr6\.md 2026-04-06 skipped/)
  expect(result.out).not.toMatch(/same-day: Apr7\.md/)
  expect(result.out).toContain('imported 1 workouts')
})

it('markdown: a rerun after a partial failure completes a same-date pair from this import', async () => {
  const pair = notesDir('am-pm', {
    'AM.md': sessionNote({
      date: '2026-01-12',
      key: 'k-am',
      rows: ['| Face Pull | 1 | 20 | lb | 12 |'],
    }),
    'PM.md': sessionNote({
      date: '2026-01-12',
      key: 'k-pm',
      rows: ['| Face Pull | 1 | 25 | lb | 10 |'],
    }),
  })
  const before = count('workouts')
  const proxy = await failingProxy(2)
  try {
    const failed = await run(
      ['--markdown', pair, '--apply', '--server', proxy.url, '--login', 'gina'],
      `${PASSWORD}\n`,
    )
    expect(failed).toMatchObject({ code: 1, err: 'import failed: sync\n' })
  } finally {
    await proxy.close()
  }
  expect(count('workouts') - before).toBe(1)
  const rerun = await applyAs('gina', pair)
  expect(rerun).toMatchObject({ code: 0, err: '' })
  expect(rerun.out).not.toContain('same-day:')
  expect(rerun.out).toContain('sessions: new 1, duplicate 1, conflict 0')
  expect(count('workouts') - before).toBe(2)
})
