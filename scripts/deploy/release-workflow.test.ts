// The deciding steps of .github/workflows/release.yml, taken from the file and run as GitHub runs
// them (bash -e, no pipefail) with stand-ins for the two scripts they call.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { REPO } from './stand-in-host.ts'

const workflow = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8')
let dir: string

/** The `run: |` block of the step with this name. */
function stepScript(name: string): string {
  const [, rest] = workflow.split(`- name: ${name}\n`)
  const block = /^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/m.exec(rest ?? '')
  if (!block?.[1] || !block[2]) throw new Error(`no step "${name}"`)
  return block[2].replaceAll(new RegExp(`^${block[1]} {2}`, 'gm'), '')
}

function runStep(name: string, env: Record<string, string> = {}) {
  writeFileSync(join(dir, 'step.sh'), stepScript(name))
  writeFileSync(join(dir, 'output'), '')
  const run = spawnSync('bash', ['-e', 'step.sh'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_OUTPUT: join(dir, 'output'),
      RUNNER_TEMP: dir,
      ...env,
    },
  })
  return {
    status: run.status,
    log: run.stdout + run.stderr,
    output: readFileSync(join(dir, 'output'), 'utf8'),
  }
}

const script = (name: string, body: string) =>
  writeFileSync(join(dir, 'scripts/deploy', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gym-release-'))
  mkdirSync(join(dir, 'scripts/deploy'), { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it.each([
  [0, 0],
  [1, 1],
])('server check: when server-state.sh exits with %i the step exits with %i', (exit, status) => {
  script('server-state.sh', `echo "server: the reason" >&2; exit ${exit}`)
  const run = runStep('Check that the live server can take this app')
  expect(run.status).toBe(status)
  expect(run.log).toContain('the reason')
  expect(run.log.includes('::error')).toBe(exit === 1)
})

it.each([
  ['free', 0, 0, 'id=abc\nattempt=1\n'],
  ['already uploaded', 3, 0, ''],
  ['being built', 4, 1, ''],
  ['unknown, as origin cannot be read', 1, 1, ''],
])('claim: when the commit is %s', (_, exit, status, output) => {
  script('upload-claim.sh', `[ ${exit} != 0 ] || echo abc; echo "claim: why" >&2; exit ${exit}`)
  const run = runStep('Claim this commit', { WHO: 'GitHub', ATTEMPT: '1', CHECKED_IN: '1' })
  expect(run.status).toBe(status)
  expect(run.output).toBe(output)
})

it('claim: refuses when only the failed jobs were run again, so the server check is an old one', () => {
  script('upload-claim.sh', 'echo abc')
  const run = runStep('Claim this commit', { WHO: 'GitHub', ATTEMPT: '2', CHECKED_IN: '1' })
  expect(run.status).toBe(1)
  expect(run.log).toContain('Re-run all jobs')
  expect(run.output).toBe('')
})

it.each([
  ['1', 0],
  ['2', 1],
])('build: attempt %s of a run whose claim is from attempt 1 exits with %i', (attempt, status) => {
  const env = { ATTEMPT: attempt, CLAIMED_IN: '1' }
  expect(runStep('Check that the claim is from this attempt', env).status).toBe(status)
})

it.each([
  ['somebody else holds the commit', 1, 0],
  ['origin cannot be read', 2, 1],
])('record: after a failed build, when %s', (_, exit, status) => {
  script('upload-claim.sh', `echo "called $1"; [ "$1" != holds ] || exit ${exit}`)
  const run = runStep('Record the upload, or free the commit', {
    CLAIM: 'abc',
    UPLOADED: 'failure',
  })
  expect(run.status).toBe(status)
  expect(run.log).not.toContain('called release')
})

it.each([
  ['success', 'uploaded'],
  ['failure', 'release'],
  ['', 'release'],
])('record: after an upload step that ended in "%s"', (uploaded, command) => {
  script('upload-claim.sh', `echo "called $1"`)
  const run = runStep('Record the upload, or free the commit', {
    CLAIM: 'abc',
    UPLOADED: uploaded,
    RUN_URL: 'https://example.com/1',
  })
  expect(run.status).toBe(0)
  expect(run.log).toContain(`called ${command}`)
})

it('names the missing secrets and does not go on without them', () => {
  const all = ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8', 'APPLE_TEAM', 'SERVER_URL']
  const env = Object.fromEntries(all.map((name) => [`HAS_${name}`, 'true']))
  expect(runStep('Check release secrets', env).output).toBe('ready=true\n')
  const run = runStep('Check release secrets', { ...env, HAS_SERVER_URL: 'false' })
  expect(run.output).toBe('ready=false\n')
  expect(run.log).toContain('missing secrets: SERVER_URL')
})

/** Each job's text, by name. */
const jobs = Object.fromEntries(
  (workflow.split('\njobs:\n')[1] ?? '')
    .split(/^ {2}(?=\w+:\n)/m)
    .slice(1)
    .map((job) => [job.slice(0, job.indexOf(':')), job]),
)

it('starts only from main, and each job only after the one that decides', () => {
  const triggers = /^on:\n([\s\S]*?)^\S/m.exec(workflow)?.[1] ?? ''
  expect(triggers.match(/^ {2}\w+:/gm)).toEqual(['  push:', '  workflow_dispatch:'])
  expect(triggers).toContain('branches: [main]')
  expect(Object.keys(jobs)).toEqual(['gate', 'claim', 'testflight', 'record'])
  expect(jobs.gate).toContain("\n    if: github.ref == 'refs/heads/main'\n")
  expect(jobs.claim).toContain("\n    if: needs.gate.outputs.ready == 'true'\n")
  expect(jobs.testflight).toContain("\n    if: needs.claim.outputs.id != ''\n")
})

it('gives no job both the secrets and the right to write', () => {
  expect(workflow).toContain('\npermissions: {}\n')
  for (const [name, job] of Object.entries(jobs)) {
    const secret = /\{\{ secrets\.|environment:/.test(job)
    expect([name, secret && job.includes(': write')]).toEqual([name, false])
  }
})
