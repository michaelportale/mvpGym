// self-update.sh on a stand-in host, with the real deploy-server.sh and server-state.sh it takes
// from main, a throwaway origin, and stand-ins for launchctl, npm, gh and GitHub's check results.
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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
let work: string
const at = (name: string) => join(host.dir, name)
const plist = () => join(host.home, 'Library/LaunchAgents/dev.gym-next.server.plist')
const paused = () => join(host.gymNext, 'updates-paused')

function run(command: string, args: string[], extra: NodeJS.ProcessEnv = {}, cwd = work) {
  const done = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...host.env, ...extra },
  })
  return { status: done.status, output: (done.stdout + done.stderr).trim() }
}

function git(...args: string[]) {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  const quiet = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false']
  const done = run('git', [...identity, ...quiet, ...args])
  if (done.status !== 0) throw new Error(done.output)
  return done.output
}

/** Commits to main on the origin. */
function merge(files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, file)), { recursive: true })
    writeFileSync(join(work, file), text)
  }
  git('add', '-A')
  git('commit', '-qm', 'change')
  git('push', '-q', 'origin', 'HEAD:main')
  return git('rev-parse', 'HEAD')
}

const check = (name: string, conclusion: string | null, app = 'github-actions') => ({
  name,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  app: { slug: app },
})
const checks = (...runs: object[]) =>
  writeFileSync(at('checks.json'), JSON.stringify({ check_runs: runs }))
const green = () => checks(check('check', 'success'), check('guard', 'success'))

const env = (extra: NodeJS.ProcessEnv = {}) => ({
  SELF_UPDATE_ORIGIN: at('origin.git'),
  SELF_UPDATE_NOTIFY: at('bin/notify'),
  ...extra,
})
const update = (command = 'run', extra: NodeJS.ProcessEnv = {}) =>
  run('zsh', [join(REPO, 'scripts/deploy/self-update.sh'), command], env(extra), host.home)
const deployByHand = (ref: string) =>
  run('zsh', [join(work, 'scripts/deploy/deploy-server.sh'), ref], env({ DEPLOY_HOST: 'local' }))

const live = () => /releases\/([0-9a-f]{40})\//.exec(readFileSync(plist(), 'utf8'))?.[1]
const lines = (name: string) =>
  existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim().split('\n') : []
const recorded = () => {
  const [newest] = JSON.parse(readFileSync(at('deployments.json'), 'utf8'))
  return newest.statuses[0].state === 'success' ? newest.sha : null
}
const db = (versions: number) =>
  `const MIGRATIONS = [\n${Array.from({ length: versions }, (_, n) => `  migrateToV${n + 1},\n`).join('')}]\n`

beforeEach(() => {
  host = createStandInHost('gym-update-')
  writeFakeGh(host.dir)
  work = at('work')
  mkdirSync(join(work, 'scripts/deploy'), { recursive: true })
  const tool = (name: string, body: string) =>
    writeFileSync(at(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  tool(
    'npm',
    `pwd > '${at('stage')}'
echo "npm sees \${GH_TOKEN:-no token}" >> '${at('token-seen')}'
[ -z "$STAND_IN_PAUSE_NOW" ] || : > '${paused()}'
[ -z "$STAND_IN_NPM_DOWN" ]`,
  )
  tool(
    'git',
    '[ -z "$STAND_IN_GIT_DOWN" ] || [ "$3" != rev-parse ] || exit 128\nexec /usr/bin/git "$@"',
  )
  tool('sleep', ':')
  tool('notify', `echo "$*" >> '${at('notes')}'`)
  // The updater's job is loaded while the file "loaded" exists. Starting the server again makes the
  // process that runs the one its plist names.
  tool(
    'launchctl',
    `echo "$*" >> '${at('launchctl')}'
case "$*" in
  bootstrap*updater.plist)
    if [ "$STAND_IN_BOOTSTRAP" = never ]; then exit 5; fi
    if [ "$STAND_IN_BOOTSTRAP" = second ] && [ ! -e '${at('once')}' ]; then : > '${at('once')}'; exit 5; fi
    : > '${at('loaded')}' ;;
  bootstrap*) rm -f '${at('running')}' ;;
  bootout*updater) rm -f '${at('loaded')}' ;;
  print*updater) [ -e '${at('loaded')}' ] ;;
esac`,
  )
  tool('lsof', 'echo 4242')
  const running = `$(grep -o '[^>]*/releases/[0-9a-f]*/server/src/main.ts' '${plist()}')`
  tool(
    'ps',
    `if [ -e '${at('running')}' ]; then cat '${at('running')}'; else echo "/x/node ${running}"; fi`,
  )
  // The server answers unless the release that is running holds a file named "broken".
  tool(
    'curl',
    `case "$*" in
  *api.github.com*) echo "$*" >> '${at('asked')}'; cat '${at('checks.json')}' ;;
  *) main="${running}"
     if [ -e "\${main%/src/main.ts}/hangs" ]; then
       case "$*" in *"-m "*) printf 000; exit 28 ;; *) exec /bin/sleep 60 ;; esac
     fi
     if [ -e "\${main%/src/main.ts}/broken" ]; then printf 500; else printf 200; fi ;;
esac`,
  )
  run('git', ['init', '-q', '-b', 'main'])
  run('git', ['init', '-q', '--bare', '-b', 'main', at('origin.git')])
  run('git', ['remote', 'add', 'origin', at('origin.git')])
  for (const name of ['deploy-server.sh', 'server-state.sh', 'self-update.sh', 'run-server.sh'])
    copyFileSync(join(REPO, 'scripts/deploy', name), join(work, 'scripts/deploy', name))
  const first = merge({
    'core/a.ts': '1',
    'server/src/main.ts': '1',
    'server/src/db.ts': db(1),
    'mcp/a.ts': '1',
    'package.json': '{}',
    'package-lock.json': '{}',
    '.nvmrc': '24\n',
    'scripts/backup.ts': '1',
    'scripts/restore-check.ts': '1',
    'scripts/gym-admin.ts': '1',
    'scripts/deploy/nightly-backup.sh': `echo backup >> '${at('backups')}'; echo "backup sees \${GH_TOKEN:-no token}" >> '${at('token-seen')}'; echo "backup ok"\n[ -z "$STAND_IN_BACKUP_DOWN" ]`,
  })
  mkdirSync(join(host.gymNext, 'bin'))
  host.writePlist({})
  const release = join(host.gymNext, 'releases', first)
  mkdirSync(release, { recursive: true })
  run('sh', ['-c', `git archive ${first} | tar -x -C '${release}'`])
  writeFileSync(plist(), readFileSync(plist(), 'utf8').replaceAll(REPO, release))
  green()
})
afterEach(() => host.remove())

describe.skipIf(skipWithoutZsh)('scripts/deploy/self-update.sh', () => {
  it('deploys a merge that changes the server, once, and tells GitHub', () => {
    const sha = merge({ 'server/src/main.ts': '2' })
    const done = update()
    expect(done.output).toContain(`now on ${sha.slice(0, 7)}`)
    expect(done.status).toBe(0)
    expect(live()).toBe(sha)
    expect(recorded()).toBe(sha)
    expect(existsSync(join(host.gymNext, 'bin/self-update.sh'))).toBe(true)
    expect(existsSync(paused())).toBe(false)
    update()
    expect(lines('backups')).toHaveLength(1)
    // An approved commit is not asked about again.
    expect(lines('asked')).toHaveLength(1)
  })

  it('leaves the server alone when only the app changed, but tells GitHub what is live', () => {
    const was = live()
    merge({ 'app/a.ts': '1', 'server/src/a.test.ts': '1' })
    expect(update().status).toBe(0)
    expect(live()).toBe(was)
    expect(recorded()).toBe(was)
    expect(lines('backups')).toEqual([])
  })

  it.each([
    ['are still running', [check('check', null), check('guard', 'success')]],
    ['failed', [check('check', 'failure'), check('guard', 'success')]],
    [
      'passed only in part',
      [check('check', 'success'), check('check', 'failure'), check('guard', 'success')],
    ],
    ['are missing', [check('check', 'success')]],
    ['come from another app', [check('check', 'success', 'other'), check('guard', 'success')]],
  ])('runs nothing from a commit whose checks %s', (_, runs) => {
    const was = live()
    merge({
      'server/src/main.ts': '2',
      'scripts/deploy/deploy-server.sh': `#!/bin/zsh\ntouch '${at('ran')}'\n`,
    })
    checks(...runs)
    expect(update().output).toContain('checks')
    expect(live()).toBe(was)
    expect(existsSync(at('ran'))).toBe(false)
    expect(lines('backups')).toEqual([])
  })

  it('names the commit it asks GitHub about', () => {
    const sha = merge({ 'server/src/main.ts': '2' })
    update()
    expect(lines('asked')[0]).toContain(`/commits/${sha}/check-runs`)
  })

  it.each([
    ['the database schema', { 'server/src/db.ts': db(2) }],
    ['how migrations are listed', { 'server/src/db.ts': 'other' }],
    ['the Node version', { '.nvmrc': '26\n', 'server/src/main.ts': '2' }],
  ])('leaves a change of %s to a person, and says so once', (_, files) => {
    const was = live()
    merge(files)
    expect(update().output).toContain('by hand')
    update()
    expect(live()).toBe(was)
    expect(lines('notes')).toHaveLength(1)
  })

  it('rolls back a release that is not healthy and never tries it again', () => {
    const was = live()
    merge({ 'server/broken': '1' })
    expect(update().output).toContain('rolling back')
    expect(live()).toBe(was)
    update()
    expect(lines('backups')).toHaveLength(1)
    expect(lines('notes')).toHaveLength(1)
    const fixed = merge({ 'server/src/main.ts': '3' })
    rmSync(join(work, 'server/broken'))
    const next = merge({ 'server/src/main.ts': '4' })
    expect(fixed).not.toBe(next)
    update()
    expect(live()).toBe(next)
  })

  it('rolls back a release that takes connections and never answers', () => {
    const was = live()
    merge({ 'server/hangs': '1' })
    expect(update().output).toContain('rolling back')
    expect(live()).toBe(was)
  })

  it('does not try a bad release again because of a merge that changes only the app', () => {
    merge({ 'server/broken': '1' })
    update()
    merge({ 'app/a.ts': '1' })
    expect(update().output).toContain('gave up')
    expect(lines('backups')).toHaveLength(1)
    expect(lines('notes')).toHaveLength(1)
  })

  it('goes on after a deploy that was cut off before the restart', () => {
    const was = live()
    const cut = merge({ 'server/src/main.ts': '2' })
    update()
    writeFileSync(at('running'), `/x/node /x/releases/${was}/server/src/main.ts\n`)
    expect(live()).toBe(cut)
    const next = merge({ 'server/broken': '1' })
    expect(next).not.toBe(cut)
    // Back to what was really running, not to the release that never started.
    expect(update().output).toContain('rolling back')
    expect(live()).toBe(was)
    expect(recorded()).toBe(null)
  })

  it('says so when the live release is the newest but not healthy', () => {
    merge({ 'app/a.ts': '1' })
    writeFileSync(join(host.gymNext, 'releases', live() ?? '', 'server/broken'), '')
    expect(update().output).toContain('not healthy')
    expect(lines('notes')).toHaveLength(1)
  })

  it('gives the token to nothing but the report to GitHub', () => {
    mkdirSync(join(host.gymNext, 'updater'), { recursive: true })
    writeFileSync(join(host.gymNext, 'updater/github-token'), 'github_pat_secret\n')
    const sha = merge({ 'server/src/main.ts': '2' })
    expect(update().output).not.toContain('github_pat_secret')
    expect(live()).toBe(sha)
    expect(lines('token-seen')).toEqual(['npm sees no token', 'backup sees no token'])
    expect(lines('gh-token')).toContain('github_pat_secret')
  })

  it('repairs its clone', () => {
    update()
    const clone = join(host.gymNext, 'updater/repo')
    writeFileSync(join(clone, '.git/index.lock'), '')
    const second = merge({ 'server/src/main.ts': '2' })
    update()
    update()
    expect(live()).toBe(second)
    rmSync(clone, { recursive: true })
    expect(update().output).not.toContain('by hand')
    const third = merge({ 'server/src/main.ts': '3' })
    update()
    expect(live()).toBe(third)
  }, 15_000)

  it('stops when it is paused during the run', () => {
    const was = live()
    merge({ 'server/src/main.ts': '2' })
    update('run', { STAND_IN_PAUSE_NOW: '1' })
    expect(live()).toBe(was)
    expect(lines('backups')).toEqual([])
  })

  it.each(['STAND_IN_NPM_DOWN', 'STAND_IN_BACKUP_DOWN'])('tries again after %s', (down) => {
    const was = live()
    const sha = merge({ 'server/src/main.ts': '2' })
    expect(update('run', { [down]: '1' }).output).toContain('try 1 of 3')
    expect(live()).toBe(was)
    update()
    expect(live()).toBe(sha)
  })

  it('gives up after three tries, so that failures do not push out the older backups', () => {
    const was = live()
    merge({ 'server/src/main.ts': '2' })
    for (let n = 0; n < 3; n++) update('run', { STAND_IN_BACKUP_DOWN: '1' })
    expect(update().output).toContain('gave up')
    expect(live()).toBe(was)
    expect(lines('backups')).toHaveLength(3)
  }, 15_000)

  it('does nothing while paused', () => {
    const was = live()
    merge({ 'server/src/main.ts': '2' })
    writeFileSync(paused(), '')
    expect(update().output).toContain('paused')
    expect(live()).toBe(was)
    expect(lines('asked')).toEqual([])
  })

  it('stays out of the way of another deploy', () => {
    const was = live()
    merge({ 'server/src/main.ts': '2' })
    const lock = join(host.gymNext, 'deploy.lock')
    const script = join(REPO, 'scripts/deploy/self-update.sh')
    const held = run(
      'zsh',
      ['-c', `zmodload zsh/system; : >>'${lock}'; zsystem flock '${lock}'; zsh '${script}' run`],
      env(),
    )
    expect(held.output).toContain('another deploy')
    expect(live()).toBe(was)
    expect(lines('notes')).toEqual([])
  })

  it.each(['on', 'off'])('turning it %s waits for a deploy, so none is cut off', (command) => {
    const lock = join(host.gymNext, 'deploy.lock')
    const script = join(REPO, 'scripts/deploy/self-update.sh')
    const held = run(
      'zsh',
      [
        '-c',
        `zmodload zsh/system; : >>'${lock}'; zsystem flock '${lock}'; zsh '${script}' ${command}`,
      ],
      env({ SELF_UPDATE_LOCK_WAIT: '1' }),
    )
    expect(held.status).not.toBe(0)
    expect(held.output).toContain('a deploy is running')
    expect(lines('launchctl')).toEqual([])
  })

  it('turning it off stops a run that has not reached the server yet', () => {
    mkdirSync(join(host.gymNext, 'updater'), { recursive: true })
    const lock = join(host.gymNext, 'updater/run.lock')
    const script = join(REPO, 'scripts/deploy/self-update.sh')
    const held = run(
      'zsh',
      ['-c', `zmodload zsh/system; : >>'${lock}'; zsystem flock '${lock}'; zsh '${script}' off`],
      env({ SELF_UPDATE_LOCK_WAIT: '1' }),
    )
    expect(held.status).not.toBe(0)
    expect(lines('launchctl')).toEqual([])
    // deploy-server.sh looks at this once more before it touches the server.
    expect(existsSync(paused())).toBe(true)
    expect(update('off').status).toBe(0)
    expect(existsSync(paused())).toBe(false)
  })

  it('lets only one deploy at a time touch the server', () => {
    const was = live()
    const sha = merge({ 'server/src/main.ts': '2' })
    const lock = join(host.gymNext, 'deploy.lock')
    const script = join(work, 'scripts/deploy/deploy-server.sh')
    const held = run(
      'zsh',
      ['-c', `zmodload zsh/system; : >>'${lock}'; zsystem flock '${lock}'; zsh '${script}' ${sha}`],
      env({ DEPLOY_HOST: 'local' }),
    )
    expect(held.status).toBe(75)
    expect(live()).toBe(was)
    expect(lines('backups')).toEqual([])
  })

  it('never replaces a release other than the one it compared with', () => {
    const old = live()
    const sha = merge({ 'server/src/main.ts': '2' })
    deployByHand(sha)
    const late = run(
      'zsh',
      [join(work, 'scripts/deploy/deploy-server.sh'), sha],
      env({ DEPLOY_HOST: 'local', FROM: old }),
    )
    expect(late.status).toBe(76)
    // It withdrew the record of the deploy that came first, and has to put it back.
    expect(recorded()).toBe(sha)
    expect(lines('backups')).toHaveLength(1)
  })

  it('does not undo a rollback made by hand', () => {
    const old = git('rev-parse', 'HEAD')
    const sha = merge({ 'server/src/main.ts': '2' })
    update()
    expect(live()).toBe(sha)
    const back = deployByHand(old)
    expect(back.output).toContain('paused')
    expect(live()).toBe(old)
    update()
    expect(live()).toBe(old)
    // Turning updates on is the decision to go forward again.
    expect(update('on').status).toBe(0)
    update()
    expect(live()).toBe(sha)
  })

  it('can go back to a commit from before the updater existed', () => {
    const script = join(work, 'scripts/deploy/self-update.sh')
    const text = readFileSync(script, 'utf8')
    rmSync(script)
    const before = merge({ 'server/src/main.ts': 'before' })
    const sha = merge({ 'scripts/deploy/self-update.sh': text, 'server/src/main.ts': '2' })
    expect(deployByHand(sha).status).toBe(0)
    const back = deployByHand(before)
    expect(back.output).toContain('deploy: done')
    expect(live()).toBe(before)
    expect(existsSync(join(host.gymNext, 'bin/self-update.sh'))).toBe(true)
  })

  it('tells of a second change of the schema too', () => {
    const second = merge({ 'server/src/db.ts': db(2) })
    update()
    deployByHand(second)
    expect(update().output).toContain('up to date')
    merge({ 'server/src/db.ts': db(3) })
    update()
    expect(lines('notes')).toHaveLength(2)
  })

  it('tells when a run stops for a reason it does not know', () => {
    const broken = () => update('run', { STAND_IN_GIT_DOWN: '1' })
    expect(broken().output).toContain('stopped unexpectedly')
    broken()
    expect(lines('notes')).toHaveLength(1)
    expect(update('status').output).toContain('stopped unexpectedly')
  })

  it('leaves no build behind when the host refuses the copy', () => {
    const sha = merge({ 'server/src/main.ts': '2' })
    const releases = join(host.gymNext, 'releases')
    chmodSync(releases, 0o555)
    try {
      expect(deployByHand(sha).status).not.toBe(0)
    } finally {
      chmodSync(releases, 0o755)
    }
    expect(lines('stage')).toHaveLength(1)
    expect(existsSync(lines('stage')[0] ?? '')).toBe(false)
  })

  it('leaves a live commit that is not on main to a person', () => {
    git('checkout', '-q', '-b', 'side')
    writeFileSync(join(work, 'server/src/main.ts'), 'side')
    git('commit', '-qam', 'side')
    const side = git('rev-parse', 'HEAD')
    deployByHand(side)
    rmSync(paused())
    git('checkout', '-q', 'main')
    merge({ 'server/src/main.ts': '2' })
    expect(update().output).toContain('not on main')
    expect(live()).toBe(side)
  })

  it('check says what it would do and does none of it', () => {
    const was = live()
    const sha = merge({ 'server/src/main.ts': '2' })
    const dry = update('check')
    expect(dry.output).toContain(`would deploy ${sha.slice(0, 7)}`)
    expect(live()).toBe(was)
    expect(lines('backups')).toEqual([])
    expect(existsSync(at('deployments.json'))).toBe(false)
  })

  it('updates the server without a GitHub token', () => {
    const sha = merge({ 'server/src/main.ts': '2' })
    expect(update('run', { STAND_IN_GH_DOWN: '1' }).status).toBe(0)
    expect(live()).toBe(sha)
  })

  it('is on only when launchd took the job', () => {
    expect(update('on', { STAND_IN_BOOTSTRAP: 'second' }).status).toBe(0)
    expect(update('status').output).toContain('update: on')
    writeFileSync(paused(), '')
    expect(update('on', { STAND_IN_BOOTSTRAP: 'never' }).status).not.toBe(0)
    expect(update('status').output).toContain('update: off')
    expect(existsSync(paused())).toBe(true)
    // launchd would load what is left there at the next login.
    expect(existsSync(join(host.home, 'Library/LaunchAgents/dev.gym-next.updater.plist'))).toBe(
      false,
    )
  })

  it('is off until turned on, and off again', () => {
    const job = join(host.home, 'Library/LaunchAgents/dev.gym-next.updater.plist')
    expect(update('status').output).toContain('off')
    expect(update('on').status).toBe(0)
    expect(readFileSync(job, 'utf8')).toContain('<integer>300</integer>')
    expect(lines('launchctl').join('\n')).toContain('bootstrap')
    expect(update('status').output).toContain('on')
    expect(update('off').status).toBe(0)
    expect(existsSync(job)).toBe(false)
  })
})

describe.skipIf(skipWithoutZsh)('scripts/deploy/updates.sh', () => {
  it('sends the token to the host unseen, in a file only its owner can read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gym-updates-'))
    try {
      // A copy, because the script reads .deploy.env, which names the real host, from its repository.
      const scripts = join(dir, 'scripts/deploy')
      mkdirSync(scripts, { recursive: true })
      copyFileSync(join(REPO, 'scripts/deploy/updates.sh'), join(scripts, 'updates.sh'))
      const token = `github_pat_${'x'.repeat(20)}`
      const sent = spawnSync('zsh', [join(scripts, 'updates.sh'), 'token'], {
        cwd: dir,
        encoding: 'utf8',
        input: `${token}\n`,
        env: { ...host.env, DEPLOY_HOST: 'local' },
      })
      expect(sent.status).toBe(0)
      expect(sent.stdout + sent.stderr).not.toContain(token)
      const file = join(host.gymNext, 'updater/github-token')
      expect(readFileSync(file, 'utf8').trim()).toBe(token)
      expect(run('sh', ['-c', `ls -l '${file}'`]).output).toMatch(/^-rw-------/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
