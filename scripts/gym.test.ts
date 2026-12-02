import { spawn } from 'node:child_process'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../server/src/app.ts'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase } from '../server/src/db.ts'

const PASSWORD = 'long enough private password'
const db = openDatabase(':memory:')
let server: Server
let url: string

beforeAll(async () => {
  await createAuth(db).provision({ login: 'alice', displayName: 'Alice', password: PASSWORD })
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  if (server) await new Promise<void>((ok, fail) => server.close((e) => (e ? fail(e) : ok())))
  db.close()
})

function gym(args: string[], stdin: string) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, ['scripts/gym.ts', ...args])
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

it('smoke succeeds against a real server', async () => {
  const r = await gym(['smoke', url, 'alice'], `${PASSWORD}\n`)
  expect(r).toEqual({ code: 0, out: 'smoke ok\n', err: '' })
})

it('smoke reports the failing step without echoing the password', async () => {
  const r = await gym(['smoke', url, 'alice'], 'wrong password here\n')
  expect(r.code).toBe(1)
  expect(r.err).toBe('smoke failed: login\n')
})

it('prints usage on bad arguments', async () => {
  const r = await gym(['smoke'], '')
  expect(r.code).toBe(1)
  expect(r.err).toContain('Usage')
})
