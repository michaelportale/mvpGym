// server-state.sh, and deploy-server.sh's use of it, run for real in a throwaway repository with
// stand-ins for gh, ssh, rsync and npm. Nothing here can reach GitHub or a real host.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createStandInHost,
  REPO,
  type StandInHost,
  skipWithoutZsh,
  writeFakeGh,
} from './stand-in-host.ts'

let host: StandInHost
let repo: string

function run(command: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const done = spawnSync(command, args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...host.env, ...extra },
  })
  return { status: done.status, output: done.stdout + done.stderr }
}
const state = (...args: string[]) =>
  run('bash', [join(repo, 'scripts/deploy/server-state.sh'), ...args])

function change(...files: string[]): string {
  for (const file of files) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), `${file} ${Math.random()}\n`)
  }
  run('git', ['add', '-A'])
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  const quiet = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false']
  run('git', [...identity, ...quiet, 'commit', '-qm', 'change'])
  return run('git', ['rev-parse', 'HEAD']).output.trim()
}

beforeEach(() => {
  host = createStandInHost('gym-state-')
  writeFakeGh(host.dir)
  repo = join(host.dir, 'repo')
  mkdirSync(join(repo, 'scripts/deploy'), { recursive: true })
  for (const name of ['server-state.sh', 'deploy-server.sh'])
    copyFileSync(join(REPO, 'scripts/deploy', name), join(repo, 'scripts/deploy', name))
  run('git', ['init', '-q', '-b', 'main'])
})
afterEach(() => host.remove())

describe.skipIf(skipWithoutZsh)('scripts/deploy/server-state.sh ready', () => {
  it('is not ready until a live commit has been recorded', () => {
    const run = state('ready', change('server/a.ts'))
    expect(run.status).toBe(1)
    expect(run.output).toContain('deploy-server.sh')
  })

  it.each([
    ['is live', [], 0],
    ['changes only the app', ['app/a.ts'], 0],
    ['changes only a server test', ['server/a.test.ts'], 0],
    ['changes the server', ['server/a.ts'], 1],
    ['changes core, which both run', ['core/a.ts', 'app/a.ts'], 1],
  ])('a commit that %s', (_, files, status) => {
    const live = change('server/a.ts', 'core/a.ts')
    expect(state('record', live).status).toBe(0)
    expect(state('ready', files.length ? change(...files) : live).status).toBe(status)
  })

  it('takes a newer server for an older app', () => {
    const app = change('app/a.ts')
    state('record', change('server/a.ts'))
    expect(state('ready', app).status).toBe(0)
  })

  it('does not trust the record once a deploy has begun', () => {
    const sha = change('server/a.ts')
    state('record', sha)
    state('forget')
    expect(state('ready', sha).status).toBe(1)
    state('record', sha)
    expect(state('ready', sha).status).toBe(0)
  })

  it('is not ready when the live commit is not in this repository', () => {
    state('record', 'f'.repeat(40))
    const run = state('ready', change('server/a.ts'))
    expect(run.status).toBe(1)
    expect(run.output).toContain('fffffff')
  })

  it('waits for a deploy that finishes later, and stops waiting in the end', () => {
    const sha = change('server/a.ts')
    const script = join(repo, 'scripts/deploy/server-state.sh')
    const sleep = join(host.dir, 'bin/sleep')
    writeFileSync(sleep, `#!/bin/sh\nexec bash '${script}' record ${sha} >/dev/null\n`, {
      mode: 0o755,
    })
    expect(state('wait', sha, '1').status).toBe(0)
    state('forget')
    writeFileSync(sleep, '#!/bin/sh\n', { mode: 0o755 })
    const late = state('wait', sha, '1')
    expect(late.status).toBe(1)
    expect(late.output).toContain('NOT READY')
  })

  it('fetches a live commit that is newer than its checkout', () => {
    const app = change('app/a.ts')
    run('git', ['init', '-q', '--bare', '-b', 'main', join(host.dir, 'origin.git')])
    run('git', ['push', '-q', join(host.dir, 'origin.git'), 'HEAD:main'])
    const checkout = join(host.dir, 'checkout')
    run('git', ['clone', '-q', join(host.dir, 'origin.git'), checkout])
    const live = change('server/a.ts')
    run('git', ['push', '-q', join(host.dir, 'origin.git'), 'HEAD:main'])
    state('record', live)
    const script = join(repo, 'scripts/deploy/server-state.sh')
    const asked = run('sh', ['-c', `cd '${checkout}' && bash '${script}' ready ${app}`])
    expect(asked.output).toContain('which includes')
    expect(asked.status).toBe(0)
  })

  it('is not ready when GitHub cannot be asked', () => {
    const sha = change('server/a.ts')
    state('record', sha)
    const script = join(repo, 'scripts/deploy/server-state.sh')
    expect(run('bash', [script, 'ready', sha], { STAND_IN_GH_DOWN: '1' }).status).toBe(1)
  })
})

describe.skipIf(skipWithoutZsh)('scripts/deploy/deploy-server.sh', () => {
  const statesAtSwitch = () => readFileSync(join(host.dir, 'at-switch'), 'utf8')

  function deploy(sha: string, extra: NodeJS.ProcessEnv = {}) {
    const tool = (name: string, body: string) =>
      writeFileSync(join(host.dir, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    tool('npm', ':')
    tool('rsync', ':')
    // Only the call that switches the release runs a script on the host.
    tool(
      'ssh',
      `case "$*" in *"zsh -s"*) cat >/dev/null
cp '${join(host.dir, 'deployments.json')}' '${join(host.dir, 'at-switch')}' 2>/dev/null
exit "\${STAND_IN_SWITCH:-0}" ;; esac`,
    )
    return run('zsh', [join(repo, 'scripts/deploy/deploy-server.sh'), sha], {
      DEPLOY_HOST: 'gym-host.invalid',
      ...extra,
    })
  }

  beforeEach(() => {
    // Everything a release holds must exist for git archive.
    change(
      ...['core/a.ts', 'server/a.ts', 'mcp/a.ts', 'package.json', 'package-lock.json'],
      ...['scripts/backup.ts', 'scripts/restore-check.ts', 'scripts/gym-admin.ts'],
      ...['scripts/deploy/run-server.sh', 'scripts/deploy/nightly-backup.sh'],
      'scripts/deploy/self-update.sh',
    )
    run('git', ['init', '-q', '--bare', join(host.dir, 'origin.git')])
    run('git', ['remote', 'add', 'origin', join(host.dir, 'origin.git')])
  })

  it('records the commit only after the switch, and trusts nothing during it', () => {
    state('record', run('git', ['rev-parse', 'HEAD']).output.trim())
    const sha = change('server/a.ts')
    const done = deploy(sha)
    expect(done.output).toContain('deploy: done')
    expect(done.status).toBe(0)
    expect(JSON.parse(statesAtSwitch())[0].statuses[0].state).toBe('inactive')
    expect(state('ready', sha).status).toBe(0)
  })

  it('leaves no commit recorded as live when the switch fails or rolls back', () => {
    const old = run('git', ['rev-parse', 'HEAD']).output.trim()
    state('record', old)
    expect(deploy(change('server/a.ts'), { STAND_IN_SWITCH: '1' }).status).toBe(1)
    expect(state('ready', old).status).toBe(1)
  })

  it('deploys the newest main without GitHub, and says it could not record it', () => {
    const sha = change('server/a.ts')
    run('git', ['push', '-q', 'origin', 'HEAD:main'])
    const done = deploy(sha, { STAND_IN_GH_DOWN: '1' })
    expect(done.status).toBe(0)
    expect(done.output).toContain('could not record')
    expect(existsSync(join(host.dir, 'deployments.json'))).toBe(false)
  })

  it('does not go back to an older commit while GitHub would still name the newer one', () => {
    const older = change('server/a.ts')
    const newer = change('server/a.ts')
    run('git', ['push', '-q', 'origin', 'HEAD:main'])
    state('record', newer)
    const refused = deploy(older, { STAND_IN_GH_DOWN: '1' })
    expect(refused.status).toBe(1)
    expect(refused.output).toContain('UNRECORDED=1')
    expect(existsSync(join(host.dir, 'at-switch'))).toBe(false)
    const forced = deploy(older, { STAND_IN_GH_DOWN: '1', UNRECORDED: '1' })
    expect(forced.status).toBe(0)
    expect(forced.output).toContain(`server-state.sh record ${older}`)
  })
})
