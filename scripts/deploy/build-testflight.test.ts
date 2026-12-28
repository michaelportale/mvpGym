// build-testflight.sh, run for real in a throwaway repository, with stand-ins for xcodebuild, npm
// and npx. Nothing here can reach Apple, and the archive always "fails", so no run gets past it.
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO, skipWithoutZsh } from './stand-in-host.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// What Xcode 27.3 printed on 2026-12-22 when its sign-in had expired, account and team replaced.
const EXPIRED = `xcodebuild[1:2] IDEDistribution: Failed to log in with account "(null)" while checking for an App Store Connect account ("Your session has expired. Please log in.")
error: exportArchive Failed to Use Accounts
  App Store Connect access for “TEAM123456” is required. Ensure that your Apple Account usernames and passwords are correct in Accounts settings.

** EXPORT FAILED **`

const APP_JSON = `${JSON.stringify({ expo: { ios: { buildNumber: '1' }, extra: {} } }, null, 2)}\n`

/** `exporting` is what the stand-in does for -exportArchive, with its log folder in $LOGS. */
function setUp(exporting: string, npx = 'exit 0') {
  const dir = mkdtempSync(join(tmpdir(), 'gym-testflight-'))
  dirs.push(dir)
  const repo = join(dir, 'repo')
  const bin = join(dir, 'bin')
  const logs = join(dir, 'P.xcdistributionlogs')
  const calls = join(dir, 'calls')
  for (const folder of [join(repo, 'scripts/deploy'), join(repo, 'app'), bin, logs])
    mkdirSync(folder, { recursive: true })
  const script = join(repo, 'scripts/deploy/build-testflight.sh')
  copyFileSync(join(REPO, 'scripts/deploy/build-testflight.sh'), script)
  writeFileSync(join(repo, 'app/app.json'), APP_JSON)

  const tool = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  tool('npm', `echo npm >> "${calls}"`)
  tool('npx', `echo npx >> "${calls}"\n${npx}`)
  // The real Xcode refuses a stand-in archive without a program in it.
  tool('xcrun', 'while [ "$1" != -o ]; do shift; done\necho program > "$2"')
  tool(
    'xcodebuild',
    `LOGS="${logs}"
case "$*" in
  *-exportArchive*)
    echo export >> "${calls}"
    test -s "$3/Products/Applications/Check.app/Check" || { echo "nothing that can be signed"; exit 70; }
    grep -q '<string>upload</string>' "$5" && grep -q 'never signs' "$5" || exit 70
    if command -v plutil >/dev/null; then
      plutil -lint "$3/Info.plist" "$3/Products/Applications/Check.app/Info.plist" "$5" || exit 70
    fi
    echo "xcodebuild[1:2] [MT] IDEDistribution: Created bundle at path \\"$LOGS\\"."
    ${exporting} ;;
  *) echo archive >> "${calls}"; echo "stand-in: no archive"; exit 65 ;;
esac`,
  )
  const git = (...args: string[]) => {
    const result = spawnSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { cwd: repo, encoding: 'utf8' },
    )
    if (result.status !== 0) throw new Error(result.stderr)
  }
  git('init', '-q')
  git('add', '-A')
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'test')

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    SERVER_URL: 'https://gym.example.com',
    APPLE_TEAM: 'TEAM123456',
  }
  for (const name of ['ASC_KEY_PATH', 'ASC_KEY_ID', 'ASC_ISSUER_ID', 'SKIP_NPM_CI'])
    delete env[name]
  return {
    dir,
    script,
    env,
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []),
    appJson: () => readFileSync(join(repo, 'app/app.json'), 'utf8'),
    build(args: string[] = [], extra: NodeJS.ProcessEnv = {}) {
      const result = spawnSync('zsh', [script, ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...env, ...extra },
      })
      return { status: result.status, output: result.stdout + result.stderr }
    },
  }
}

// `exec` so that stopping the stand-in stops the wait too.
const SIGNED_IN = `echo "APIClient (name: ) got status code 200 to a GET request to URL: https://appstoreconnect.apple.com/iris/x" > "$LOGS/IDEDistributionAppStoreConnect.log"
    exec sleep 25`

describe.skipIf(skipWithoutZsh)('scripts/deploy/build-testflight.sh', () => {
  it('stops before any build work when the Xcode sign-in has expired, and says how to fix it', () => {
    const { build, calls, appJson } = setUp(`cat <<'EOF'\n${EXPIRED}\nEOF\n    exit 70`)
    const run = build()
    expect(run.status).toBe(1)
    expect(run.output).toContain('Your session has expired')
    expect(run.output).toContain('Xcode > Settings > Accounts')
    expect(run.output).toContain('TEAM123456')
    expect(calls()).toEqual(['export'])
    expect(appJson()).toBe(APP_JSON)
  })

  it('explains a refused sign-in even when Xcode gives no reason', () => {
    const { build, calls } = setUp('echo "error: exportArchive Failed to Use Accounts"; exit 70')
    const run = build()
    expect(run.status).toBe(1)
    expect(run.output).toContain('Xcode > Settings > Accounts')
    expect(calls()).toEqual(['export'])
  })

  it('stops the check as soon as the sign-in is accepted, then builds', () => {
    const { build, calls } = setUp(SIGNED_IN)
    const started = Date.now()
    const run = build()
    expect(run.output).toContain('App Store Connect sign-in works')
    expect(run.output).toContain('archive failed')
    expect(calls()).toEqual(['export', 'npm', 'npx', 'archive'])
    // Left running, the export would go on to create an upload record at Apple.
    expect(Date.now() - started).toBeLessThan(20_000)
  })

  it('warns and builds when the check fails for another reason', () => {
    const { build, calls } = setUp('echo "error: exportArchive something else"; exit 70')
    const run = build()
    expect(run.output).toContain('could not check the App Store Connect sign-in')
    expect(run.output).toContain('something else')
    expect(calls()).toEqual(['export', 'npm', 'npx', 'archive'])
  })

  it('does not take a refused request for a working sign-in', () => {
    const { build } = setUp(
      `${SIGNED_IN.replace('code 200', 'code 401').replace('exec sleep 25', 'exit 70')}`,
    )
    const run = build()
    expect(run.output).not.toContain('sign-in works')
    expect(run.output).toContain('could not check the App Store Connect sign-in')
  })

  it('does not check the Xcode sign-in when it is not used', () => {
    const { build, calls, dir } = setUp('exit 70')
    build(['--no-upload'])
    expect(calls()).toEqual(['npm', 'npx', 'archive'])
    const key = join(dir, 'key')
    writeFileSync(key, 'not a key')
    build([], { ASC_KEY_PATH: key, ASC_KEY_ID: 'ID', ASC_ISSUER_ID: 'ISSUER' })
    expect(calls()).toEqual(['npm', 'npx', 'archive', 'npm', 'npx', 'archive'])
  })

  it('--check runs every check and builds nothing', () => {
    const ready = setUp(SIGNED_IN)
    const run = ready.build(['--check'])
    expect(run.status).toBe(0)
    expect(run.output).toContain('App Store Connect sign-in works')
    expect(ready.calls()).toEqual(['export'])
    expect(ready.appJson()).toBe(APP_JSON)

    writeFileSync(join(ready.dir, 'repo/stray'), '')
    const dirty = ready.build(['--check'])
    expect(dirty.status).toBe(1)
    expect(dirty.output).toContain('commit or stash')

    const expired = setUp('echo "error: exportArchive Failed to Use Accounts"; exit 70')
    expect(expired.build(['--check']).status).toBe(1)
  })

  it('leaves no check running when it is interrupted', async () => {
    const { script, env, dir } = setUp('echo $$ > "$LOGS/pid"; exec sleep 25')
    const pidFile = join(dir, 'P.xcdistributionlogs/pid')
    const child = spawn('zsh', [script], { env, detached: true, stdio: 'ignore' })
    const closed = new Promise((resolve) => child.on('close', resolve))
    const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0)
    await expect.poll(pid, { timeout: 15_000 }).toBeGreaterThan(0)
    const check = pid()
    // Only the script: a background job in zsh ignores the terminal's Ctrl-C.
    process.kill(child.pid as number, 'SIGINT')
    await closed
    await expect.poll(() => spawnSync('kill', ['-0', String(check)]).status).not.toBe(0)
  }, 30_000)

  it('puts app.json back when it is interrupted', async () => {
    const { script, env, calls, appJson } = setUp(SIGNED_IN, 'exec sleep 25')
    // Its own process group, signalled whole, is what Ctrl-C does in a terminal.
    const child = spawn('zsh', [script], { env, detached: true, stdio: 'ignore' })
    const closed = new Promise((resolve) => child.on('close', resolve))
    await expect.poll(calls, { timeout: 15_000 }).toContain('npx')
    expect(appJson()).toContain('gym.example.com')
    process.kill(-(child.pid as number), 'SIGINT')
    await closed
    expect(appJson()).toBe(APP_JSON)
  }, 30_000)
})
