import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

// The Stop hook runs against a throwaway repo. tsc and vitest are stubs: tsc always passes, and
// vitest fails when a file it is given holds a broken assertion. What is under test is which files
// the hook hands them, not the real tools.
const hook = resolve(import.meta.dirname, '../.claude/hooks/stop-checks.sh')
const broken = 'expect(120).toBe(90)\n'

// Inherited GIT_DIR or GIT_INDEX_FILE (when run from a git hook) would point git at the real repo.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mvpgym-stop-checks-'))
  const bin = join(dir, 'node_modules/.bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'tsc'), '#!/bin/sh\nexit 0\n')
  writeFileSync(
    join(bin, 'vitest'),
    `#!/bin/sh\nfor f in "$@"; do\n  if [ -f "$f" ] && grep -q 'toBe(90)' "$f"; then echo "FAIL $f: expected 120 to be 90"; exit 1; fi\ndone\nexit 0\n`,
  )
  chmodSync(join(bin, 'tsc'), 0o755)
  chmodSync(join(bin, 'vitest'), 0o755)
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')
  mkdirSync(join(dir, 'core/src'), { recursive: true })
  writeFileSync(join(dir, 'core/src/rest.test.ts'), 'expect(120).toBe(120)\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function git(...args: string[]) {
  const r = spawnSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      ...args,
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env,
    },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function runHook(stopHookActive = false) {
  return spawnSync('bash', [hook], {
    cwd: dir,
    input: JSON.stringify({ stop_hook_active: stopHookActive }),
    encoding: 'utf8',
    env: { ...env, CLAUDE_PROJECT_DIR: dir },
  })
}

function pretendPushed() {
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
}

it('exits 2 when the failing change was committed before Stop', () => {
  pretendPushed()
  git('switch', '-q', '-c', 'feature')
  writeFileSync(join(dir, 'core/src/rest.test.ts'), broken)
  git('commit', '-q', '-am', 'break it')
  const r = runHook()
  expect(r.status).toBe(2)
  expect(r.stderr).toContain('Stop check failed: vitest related')
  expect(r.stderr).toContain('expected 120 to be 90')
})

it('exits 2 for an unpushed commit on main itself', () => {
  pretendPushed()
  writeFileSync(join(dir, 'core/src/rest.test.ts'), broken)
  git('commit', '-q', '-am', 'break it')
  expect(runHook().status).toBe(2)
})

it('still exits 2 for an uncommitted failing change', () => {
  pretendPushed()
  writeFileSync(join(dir, 'core/src/rest.test.ts'), broken)
  expect(runHook().status).toBe(2)
})

it('exits 0 when the branch has no changes since origin/main', () => {
  pretendPushed()
  git('switch', '-q', '-c', 'feature')
  const r = runHook()
  expect(r.status).toBe(0)
  expect(r.stderr).toBe('')
})

it('falls back to HEAD without origin/main, so only uncommitted changes count', () => {
  writeFileSync(join(dir, 'core/src/rest.test.ts'), broken)
  git('commit', '-q', '-am', 'break it')
  const r = runHook()
  expect(r.status).toBe(0)
  expect(r.stderr).toContain('no origin/main merge base, checking uncommitted changes only')
  writeFileSync(join(dir, 'core/src/other.test.ts'), broken)
  expect(runHook().status).toBe(2)
})

it('checks again on a second stop, but warns instead of blocking', () => {
  pretendPushed()
  writeFileSync(join(dir, 'core/src/rest.test.ts'), broken)
  const r = runHook(true)
  expect(r.status).toBe(0)
  expect(JSON.parse(r.stdout).systemMessage).toContain('vitest related still failing')
  writeFileSync(join(dir, 'core/src/rest.test.ts'), 'expect(90).toBe(120)\n')
  // The stub repo has no app tools, so a passing core change still reports the skipped app typecheck.
  const { systemMessage } = JSON.parse(runHook(true).stdout)
  expect(systemMessage).toBe('Stop checks: app typecheck skipped: run npm install in app/')
})

it('warns when the tools are not installed', () => {
  pretendPushed()
  rmSync(join(dir, 'node_modules'), { recursive: true })
  const r = runHook()
  expect(r.status).toBe(0)
  expect(JSON.parse(r.stdout).systemMessage).toContain('all checks skipped: run npm install')
})
