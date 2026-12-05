import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

beforeAll(async () => {
  await createAuth(db).provision({ login: 'alice', displayName: 'Alice', password: PASSWORD })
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
