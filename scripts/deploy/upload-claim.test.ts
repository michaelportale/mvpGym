// upload-claim.sh, run for real by two clones of a throwaway origin: this Mac and GitHub.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('./upload-claim.sh', import.meta.url))
let dir: string
let mac: string
let github: string

function run(cwd: string, command: string, ...args: string[]) {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8' })
  return { status: done.status, out: done.stdout.trim(), err: done.stderr }
}
const claim = (cwd: string, ...args: string[]) => run(cwd, 'bash', SCRIPT, ...args)

function commit(): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  const quiet = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false']
  run(mac, 'git', ...identity, ...quiet, 'commit', '-q', '--allow-empty', '-m', 'change')
  run(mac, 'git', 'push', '-q', 'origin', 'HEAD:main')
  run(github, 'git', 'pull', '-q', 'origin', 'main')
  return run(mac, 'git', 'rev-parse', 'HEAD').out
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gym-claim-'))
  mac = join(dir, 'mac')
  github = join(dir, 'github')
  run(dir, 'git', 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  for (const clone of [mac, github]) {
    mkdirSync(clone)
    run(clone, 'git', 'init', '-q', '-b', 'main')
    run(clone, 'git', 'remote', 'add', 'origin', join(dir, 'origin.git'))
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('gives a commit to the first that asks and names it to the second', () => {
  const sha = commit()
  expect(claim(mac, 'check', sha).status).toBe(0)
  const first = claim(mac, 'claim', sha, 'ship.sh')
  expect(first.status).toBe(0)
  expect(claim(mac, 'holds', sha, first.out).status).toBe(0)
  expect(claim(github, 'uploaded', sha, '0'.repeat(40), 'uploaded build 1').status).not.toBe(0)
  expect(claim(mac, 'holds', sha, first.out).status).toBe(0)
  const second = claim(github, 'claim', sha, 'GitHub run 7')
  expect(second.status).toBe(4)
  expect(second.out).toBe('')
  expect(second.err).toContain('ship.sh')
  expect(second.err).toContain(`git push origin :refs/tags/testflight/${sha}`)
})

it('can be claimed again once released, and only its holder releases it', () => {
  const sha = commit()
  const id = claim(mac, 'claim', sha, 'ship.sh').out
  expect(claim(github, 'release', sha, '0'.repeat(40)).status).not.toBe(0)
  expect(claim(mac, 'holds', sha, id).status).toBe(0)
  expect(claim(mac, 'release', sha, id).status).toBe(0)
  expect(claim(mac, 'holds', sha, id).status).not.toBe(0)
  expect(claim(github, 'claim', sha, 'GitHub run 7').status).toBe(0)
})

it('keeps the record of an upload', () => {
  const sha = commit()
  const id = claim(mac, 'claim', sha, 'ship.sh').out
  expect(claim(mac, 'uploaded', sha, id, 'uploaded build 42').status).toBe(0)
  const later = claim(github, 'claim', sha, 'GitHub run 7')
  expect(later.status).toBe(3)
  expect(later.err).toContain('uploaded build 42')
  expect(claim(mac, 'release', sha, id).status).not.toBe(0)
})

it('refuses an older commit once a newer one has the TestFlight upload', () => {
  const old = commit()
  const newer = commit()
  claim(mac, 'claim', newer, 'ship.sh')
  const late = claim(github, 'claim', old, 'GitHub run 7')
  expect(late.status).toBe(3)
  expect(late.err).toContain(newer.slice(0, 7))
  expect(claim(github, 'claim', commit(), 'GitHub run 8').status).toBe(0)
})

it('claims nothing when origin cannot be reached', () => {
  const sha = commit()
  run(mac, 'git', 'remote', 'set-url', 'origin', join(dir, 'gone.git'))
  const lost = claim(mac, 'claim', sha, 'ship.sh')
  expect(lost.status).toBe(1)
  expect(lost.out).toBe('')
  expect(claim(mac, 'holds', sha, '0'.repeat(40)).status).toBe(2)
})
