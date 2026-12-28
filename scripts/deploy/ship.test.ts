// ship.sh, run for real in a throwaway repository with its own origin, against a stand-in host.
// deploy-server.sh and build-testflight.sh are stand-ins, except that the list of files a release
// holds and the state of the live server come from the real deploy-server.sh. Nothing here can reach a real host or Apple.
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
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
let calls: string
let live: string
let sick: string
let claims: string

const tool = (file: string, body: string) =>
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })

function git(...args: string[]): string {
  const result = spawnSync(
    'git',
    [
      ...['-c', 'user.name=Test', '-c', 'user.email=test@example.com'],
      ...['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
    ],
    { cwd: repo, encoding: 'utf8' },
  )
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

/** Commits a change to each file and pushes it to origin's main. Returns the commit. */
function change(...files: string[]): string {
  for (const file of files) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), `${file} ${Math.random()}\n`)
  }
  git('add', '-A')
  git('commit', '-qm', 'change')
  git('push', '-q', 'origin', 'HEAD:main')
  return git('rev-parse', 'HEAD')
}

const goesLive = (sha: string) => writeFileSync(live, sha)
const liveNow = () => readFileSync(live, 'utf8')
const called = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trimEnd().split('\n') : [])

function ship(args: string[] = [], extra: NodeJS.ProcessEnv = {}) {
  const run = spawnSync('zsh', [join(repo, 'scripts/deploy/ship.sh'), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...host.env, DEPLOY_HOST: 'gym-host.invalid', ...extra },
  })
  return { status: run.status, output: run.stdout + run.stderr }
}

beforeEach(() => {
  host = createStandInHost('gym-ship-')
  repo = join(host.dir, 'repo')
  calls = join(host.dir, 'calls')
  live = join(host.dir, 'live')
  sick = join(host.dir, 'sick')
  claims = join(host.dir, 'claims-while-building')
  const bin = join(host.dir, 'bin')
  const scripts = join(repo, 'scripts/deploy')
  mkdirSync(scripts, { recursive: true })
  for (const name of ['ship.sh', 'server-state.sh', 'upload-claim.sh'])
    copyFileSync(join(REPO, 'scripts/deploy', name), join(scripts, name))
  writeFakeGh(host.dir)
  // A copy, because the script reads .deploy.env, which names the real host, from its own repository.
  const real = join(host.dir, 'real/scripts/deploy')
  mkdirSync(real, { recursive: true })
  copyFileSync(join(REPO, 'scripts/deploy/deploy-server.sh'), join(real, 'deploy-server.sh'))
  tool(
    join(scripts, 'deploy-server.sh'),
    `case "$1" in --*) exec zsh '${join(host.dir, 'real/scripts/deploy/deploy-server.sh')}' "$1" ;; esac
echo "deploy $1" >> '${calls}'
case "$STAND_IN_DEPLOY" in
  fail) echo "backup failed: not deploying"; exit 1 ;;
  rollback) echo "health check failed: rolling back"; exit 1 ;;
  down) rm '${live}'; echo "ROLLBACK FAILED"; exit 1 ;;
  nothing) exit 0 ;;
  sick) touch '${sick}' ;;
  moves) git -C '${repo}' checkout -q HEAD~1 ;;
esac
printf %s "$1" > '${live}'`,
  )
  tool(
    join(scripts, 'build-testflight.sh'),
    `echo "build\${1:+ $1}" >> '${calls}'
if [ "$1" = --check ]; then
  [ "$STAND_IN_BUILD" != refused ] || { echo "testflight: commit or stash your changes first"; exit 1; }
  exit 0
fi
git -C '${repo}' ls-remote origin 'refs/tags/testflight/*' >> '${claims}'
case "$STAND_IN_BUILD" in
  stopped-building) kill -INT $PPID; sleep 1; exit 1 ;;
  stopped-uploading) echo "testflight: archived: /x"; kill -INT $PPID; sleep 1; exit 1 ;;
esac
[ "$STAND_IN_BUILD" != fail ] || { echo "testflight: archive failed"; exit 1; }
echo "testflight: uploaded build 202612280915; TestFlight emails you when it has processed"`,
  )
  // ssh joins its arguments with spaces and hands the line to the host's shell, as this does.
  tool(
    join(bin, 'ssh'),
    `[ -z "$STAND_IN_SSH_DOWN" ] || { echo "ssh: connect: timed out" >&2; exit 255; }
shift; exec /bin/sh -c "$*"`,
  )
  tool(join(bin, 'lsof'), `[ -s '${live}' ] && echo 4242`)
  tool(
    join(bin, 'ps'),
    `echo "/x/node /x/Library/Application Support/gym-next/releases/$(cat '${live}')/server/src/main.ts"`,
  )
  tool(
    join(bin, 'curl'),
    `if [ -e '${sick}' ]; then printf 500; elif [ -s '${live}' ]; then printf 200; else printf 000; fi`,
  )
  tool(join(bin, 'sleep'), ':')
  host.writePlist({})
  git('init', '-q', '-b', 'main')
  git('init', '-q', '--bare', '-b', 'main', join(host.dir, 'origin.git'))
  git('remote', 'add', 'origin', join(host.dir, 'origin.git'))
  goesLive(change('server/src/main.ts', 'core/src/a.ts', 'app/a.ts', 'package-lock.json'))
})
afterEach(() => host.remove())

describe.skipIf(skipWithoutZsh)('scripts/deploy/ship.sh', () => {
  it.each([
    'server/src/main.ts',
    'core/src/a.ts',
    'mcp/src/main.ts',
    'package.json',
    'package-lock.json',
    'scripts/deploy/run-server.sh',
  ])('deploys, checks and then builds when %s changed', (file) => {
    const sha = change(file, 'app/a.ts')
    const run = ship()
    expect(run.output).toContain(`server: deployed ${sha.slice(0, 7)}`)
    expect(run.output).toContain('app: uploaded build 202612280915')
    expect(run.status).toBe(0)
    expect(called()).toEqual(['build --check', `deploy ${sha}`, 'build'])
  })

  it.each([
    ['the app', 'app/a.ts'],
    ['the app’s own dependencies', 'app/package-lock.json'],
    ['docs', 'docs/a.md'],
    ['a test beside the server', 'server/src/main.test.ts'],
  ])('skips the deploy when only %s changed', (_, file) => {
    const was = liveNow()
    change(file)
    const run = ship()
    expect(run.status).toBe(0)
    expect(run.output).toContain(`server: not deployed, still on ${was.slice(0, 7)}`)
    expect(run.output).toContain('app: uploaded build 202612280915')
    expect(called()).toEqual(['build --check', 'build'])
  })

  it('deploys when only the way a release is made changed', () => {
    appendFileSync(join(repo, 'scripts/deploy/deploy-server.sh'), '# changed\n')
    const sha = change('docs/a.md')
    expect(ship().status).toBe(0)
    expect(called()).toEqual(['build --check', `deploy ${sha}`, 'build'])
  })

  it('builds without a deploy when nothing changed, as after a failed build', () => {
    expect(ship().status).toBe(0)
    expect(called()).toEqual(['build --check', 'build'])
  })

  it.each([
    ['the server is not running', () => rmSync(live)],
    ['it runs from no release folder', () => goesLive('main')],
    ['this repository does not have its commit', () => goesLive('0'.repeat(40))],
  ])('deploys when it cannot tell: %s', (_, arrange) => {
    arrange()
    const run = ship()
    expect(run.output).toContain('cannot tell')
    expect(run.status).toBe(0)
    expect(called()).toEqual(['build --check', `deploy ${git('rev-parse', 'HEAD')}`, 'build'])
  })

  it.each([
    ['fail', false],
    ['rollback', false],
    ['down', true],
  ])('does not build when the deploy ends in: %s', (ends, down) => {
    const was = liveNow()
    const sha = change('server/src/main.ts')
    const run = ship([], { STAND_IN_DEPLOY: ends })
    expect(run.status).toBe(1)
    expect(run.output).toContain('the deploy failed or was rolled back')
    expect(run.output).toContain(
      down ? 'THE SERVER IS NOT HEALTHY' : `the server is healthy on ${was.slice(0, 7)}`,
    )
    expect(run.output).toContain('app: not built')
    expect(called()).toEqual(['build --check', `deploy ${sha}`])
  })

  it.each([
    ['is still on the old commit', 'nothing', 'not on'],
    ['is not healthy', 'sick', 'NOT HEALTHY'],
  ])('does not build when the deploy passes but the server %s', (_, ends, message) => {
    change('server/src/main.ts')
    const run = ship([], { STAND_IN_DEPLOY: ends })
    expect(run.status).toBe(1)
    expect(run.output).toContain(message)
    expect(called()).not.toContain('build')
  })

  it('does not build when the server needs no deploy but is not healthy', () => {
    change('app/a.ts')
    writeFileSync(sick, '')
    const run = ship()
    expect(run.status).toBe(1)
    expect(run.output).toContain('NOT HEALTHY')
    expect(called()).toEqual(['build --check'])
  })

  it('says the server is deployed when only the build fails, and can be run again', () => {
    const sha = change('core/src/a.ts')
    const run = ship([], { STAND_IN_BUILD: 'fail' })
    expect(run.status).toBe(1)
    expect(run.output).toContain(`server: deployed ${sha.slice(0, 7)}`)
    expect(run.output).toContain('app: no confirmed upload')
    expect(ship().status).toBe(0)
    expect(called()).toEqual(['build --check', `deploy ${sha}`, 'build', 'build --check', 'build'])
  })

  it('does not deploy when the build would refuse to start', () => {
    change('server/src/main.ts')
    const run = ship([], { STAND_IN_BUILD: 'refused' })
    expect(run.status).toBe(1)
    expect(run.output).toContain('commit or stash')
    expect(called()).toEqual(['build --check'])
  })

  it('does nothing unless the commit checked out is origin’s main', () => {
    git('commit', '-q', '--allow-empty', '-m', 'not pushed')
    const run = ship()
    expect(run.status).toBe(1)
    expect(run.output).toContain('origin/main')
    expect(called()).toEqual([])
  })

  it('does not build another commit than the one it deployed', () => {
    change('server/src/main.ts')
    const run = ship([], { STAND_IN_DEPLOY: 'moves' })
    expect(run.status).toBe(1)
    expect(run.output).toContain('checked out changed')
    expect(called()).not.toContain('build')
  })

  it.each([
    ['server/src/main.ts', 'would deploy'],
    ['app/a.ts', 'would not deploy'],
  ])('dry run: says what it would do after a change to %s, and does none of it', (file, says) => {
    change(file)
    const state = () => [liveNow(), git('for-each-ref'), git('status', '--porcelain')]
    const before = state()
    const run = ship(['--dry-run'])
    expect(run.status).toBe(0)
    expect(run.output).toContain(says)
    expect(run.output).toContain('would build')
    expect(called()).toEqual(['build --check'])
    expect(state()).toEqual(before)
  })

  it('dry run: an unreachable host reads as cannot tell', () => {
    const run = ship(['--dry-run'], { STAND_IN_SSH_DOWN: '1' })
    expect(run.output).toContain('cannot tell')
    expect(run.output).toContain('would deploy')
    expect(called()).toEqual(['build --check'])
  })

  it('refuses an option it does not know, so a mistyped --dry-run ships nothing', () => {
    expect(ship(['--dryrun']).status).toBe(2)
    expect(called()).toEqual([])
  })

  const claim = (sha: string, ...args: string[]) =>
    spawnSync(
      'bash',
      [join(repo, 'scripts/deploy/upload-claim.sh'), args[0] ?? 'claim', sha, ...args.slice(1)],
      {
        cwd: repo,
        encoding: 'utf8',
        env: host.env,
      },
    )
  const tags = () => git('ls-remote', 'origin', 'refs/tags/testflight/*')

  it('claims the commit while it builds and leaves a record of the upload', () => {
    const sha = git('rev-parse', 'HEAD')
    expect(ship().status).toBe(0)
    expect(readFileSync(claims, 'utf8')).toContain(sha)
    expect(claim(sha, 'check').stderr).toContain('uploaded build 202612280915')
    const again = ship()
    expect(again.status).toBe(0)
    expect(again.output).toContain('already uploaded')
    expect(called()).toEqual(['build --check', 'build', 'build --check'])
  })

  it('still deploys the server, but does not build, when GitHub is building the commit', () => {
    const sha = change('server/src/main.ts')
    expect(claim(sha, 'claim', 'GitHub run 7').status).toBe(0)
    const run = ship()
    expect(run.status).toBe(1)
    expect(run.output).toContain('GitHub run 7')
    expect(called()).toEqual(['build --check', `deploy ${sha}`])
    expect(tags()).toContain(sha)
  })

  it('gives the claim up when the build fails', () => {
    expect(ship([], { STAND_IN_BUILD: 'fail' }).status).toBe(1)
    expect(tags()).toBe('')
  })

  it('stopped with Ctrl-C while building, gives the claim up', () => {
    expect(ship([], { STAND_IN_BUILD: 'stopped-building' }).status).not.toBe(0)
    expect(tags()).toBe('')
  })

  it('stopped with Ctrl-C while uploading, keeps the claim, as Apple may have the build', () => {
    const run = ship([], { STAND_IN_BUILD: 'stopped-uploading' })
    expect(run.status).not.toBe(0)
    expect(run.output).toContain('App Store Connect')
    expect(tags()).toContain(git('rev-parse', 'HEAD'))
  })

  it('tells GitHub what is live when it finds the server ready without a deploy', () => {
    const was = liveNow()
    change('app/a.ts')
    expect(ship().status).toBe(0)
    expect(JSON.parse(readFileSync(join(host.dir, 'deployments.json'), 'utf8'))).toMatchObject([
      { sha: was, environment: 'server', statuses: [{ state: 'success' }] },
    ])
  })

  it('ships when GitHub cannot be told, and says so', () => {
    const run = ship([], { STAND_IN_GH_DOWN: '1' })
    expect(run.status).toBe(0)
    expect(run.output).toContain('could not record')
  })

  it('dry run: says that the commit is already uploaded', () => {
    expect(ship().status).toBe(0)
    const run = ship(['--dry-run'])
    expect(run.status).toBe(0)
    expect(run.output).toContain('already uploaded')
    expect(run.output).not.toContain('would build')
  })

  // The stand-ins above fix what lsof, ps and curl print. This asks the real ones.
  it.skipIf(process.platform !== 'darwin')('reads a really running server on macOS', async () => {
    for (const name of ['lsof', 'ps', 'curl']) rmSync(join(host.dir, 'bin', name))
    const short = liveNow().slice(0, 7)
    const release = join(host.gymNext, 'releases', liveNow(), 'server/src')
    mkdirSync(release, { recursive: true })
    const main = join(realpathSync(release), 'main.ts')
    writeFileSync(
      main,
      `import { createServer } from 'node:http'
const server = createServer((req, res) => {
  res.statusCode = req.url === '/openapi.json' ? 200 : 404
  res.end()
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))\n`,
    )
    const server = spawn(process.execPath, [main], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      const port = await new Promise<string>((done) =>
        server.stdout.once('data', (data) => done(String(data).trim())),
      )
      host.writePlist({ env: { PORT: port } })
      const run = ship(['--dry-run'])
      expect(run.output).toContain('would not deploy')
      expect(run.output).toContain(`healthy on ${short}`)
      expect(run.status).toBe(0)
    } finally {
      server.kill()
    }
  })
})
