// invite.sh, run for real against a stand-in host: a temporary HOME with a launchd plist, a
// stub `ssh` that runs the remote script locally, and the repository as the "running release".
// Nothing here can reach a real host: the script runs from a temporary copy (so there is no
// .deploy.env), DEPLOY_HOST is a name that does not resolve, and `ssh` is the stub.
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
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../server/src/db.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')
const hasZsh = spawnSync('zsh', ['-c', 'exit 0']).status === 0
// CI installs zsh for this. There the tests run whatever happens, so a missing zsh fails them
// instead of skipping them unseen.
const skip = !hasZsh && !process.env.CI
const REAL_PLISTBUDDY = '/usr/libexec/PlistBuddy'

/** `PlistBuddy -c 'Print :A:B' file`, for machines without it: strings in nested dicts and arrays. */
const FAKE_PLISTBUDDY = `
const [, , , command, file] = process.argv
const keys = /^Print :(.*)$/.exec(command)[1].split(':')
const tokens = require('node:fs').readFileSync(file, 'utf8')
  .match(/<(key|string)>[^<]*<\\/\\1>|<\\/?(dict|array)>/g)
let at = 0
const text = (t) => t.replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
function value() {
  const t = tokens[at++]
  if (t === '<dict>') {
    const dict = {}
    while (tokens[at] !== '</dict>') { const key = text(tokens[at++]); dict[key] = value() }
    at++
    return dict
  }
  if (t === '<array>') {
    const list = []
    while (tokens[at] !== '</array>') list.push(value())
    at++
    return list
  }
  return text(t)
}
let found = value()
for (const key of keys) found = found?.[key]
if (typeof found !== 'string') { console.error('Print: Entry, ":' + keys.join(':') + '", Does Not Exist'); process.exit(1) }
console.log(found)
`

let dir: string
let home: string
let plistDb: string
let otherDb: string
let sshLog: string

const xml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The server's launchd agent, as deploy-server.sh leaves it. */
function writePlist(agent: { env?: Record<string, string>; workingDirectory?: string }) {
  const env = { GYM_NEXT_NODE: process.execPath, PORT: '3000', ...agent.env }
  const entries = Object.entries(env)
    .map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`)
    .join('')
  const wd = agent.workingDirectory
    ? `<key>WorkingDirectory</key><string>${xml(agent.workingDirectory)}</string>`
    : ''
  writeFileSync(
    join(home, 'Library/LaunchAgents/dev.gym-next.server.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.gym-next.server</string>
<key>ProgramArguments</key><array>
<string>${xml(join(REPO, 'scripts/deploy/run-server.sh'))}</string>
<string>${xml(join(REPO, 'server/src/main.ts'))}</string>
</array>
<key>EnvironmentVariables</key><dict>${entries}</dict>
${wd}
</dict></plist>
`,
  )
}

/** The host's secrets.env, which run-server.sh loads for the server. */
function writeSecrets(text: string, mode = 0o600) {
  const file = join(home, 'Library/Application Support/gym-next/secrets.env')
  writeFileSync(file, text)
  chmodSync(file, mode)
}

function invite(args: string[]) {
  const run = spawnSync('zsh', [join(dir, 'repo/scripts/deploy/invite.sh'), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: home,
      DEPLOY_HOST: 'gym-host.invalid',
      // A DATABASE_PATH in the operator's own shell must not decide anything on the host.
      DATABASE_PATH: join(dir, 'operator-shell.db'),
      ...(existsSync(REAL_PLISTBUDDY) ? {} : { PLISTBUDDY: join(dir, 'bin/PlistBuddy') }),
    },
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

const users = (file: string) => {
  const db = openDatabase(file)
  try {
    return db.prepare('SELECT login, display_name FROM users ORDER BY login').all()
  } finally {
    db.close()
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gym-invite-sh-'))
  home = join(dir, 'home')
  sshLog = join(dir, 'ssh.log')
  for (const folder of [
    'repo/scripts/deploy',
    'bin',
    'home/Library/LaunchAgents',
    'home/Library/Application Support/gym-next',
    'work/data',
  ])
    mkdirSync(join(dir, folder), { recursive: true })
  copyFileSync(join(REPO, 'scripts/deploy/invite.sh'), join(dir, 'repo/scripts/deploy/invite.sh'))
  // ssh joins its arguments with spaces and hands the line to the host's shell, as this does.
  writeFileSync(
    join(dir, 'bin/ssh'),
    `#!/bin/sh\nprintf '%s\\n' "$1" >> '${sshLog}'\nshift\nexec /bin/sh -c "$*"\n`,
  )
  writeFileSync(join(dir, 'bin/fake-plistbuddy.cjs'), FAKE_PLISTBUDDY)
  writeFileSync(
    join(dir, 'bin/PlistBuddy'),
    `#!/bin/sh\nexec '${process.execPath}' '${join(dir, 'bin/fake-plistbuddy.cjs')}' "$@"\n`,
  )
  if (process.platform !== 'darwin')
    // run-server.sh asks BSD stat for the file mode; GNU stat spells that differently.
    writeFileSync(
      join(dir, 'bin/stat'),
      `#!/bin/sh\nif [ "$1" = -f ] && [ "$2" = %Lp ]; then exec /usr/bin/stat -c %a "$3"; fi\nexec /usr/bin/stat "$@"\n`,
    )
  for (const tool of ['ssh', 'PlistBuddy', 'stat'])
    if (existsSync(join(dir, 'bin', tool))) chmodSync(join(dir, 'bin', tool), 0o755)
  plistDb = join(dir, 'plist.db')
  otherDb = join(dir, 'work/data/app.db')
  for (const file of [plistDb, otherDb, join(dir, 'operator-shell.db')]) openDatabase(file).close()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe.skipIf(skip)('scripts/deploy/invite.sh against a stand-in host', () => {
  it('invites into the database the launchd agent names, and prints the code line alone on stdout', () => {
    writePlist({ env: { DATABASE_PATH: plistDb } })
    const run = invite(['bob', 'Bob "B" $(touch pwned) `id` O\'Doe', 'lb'])
    expect(run.stderr).toContain(`invite: database ${plistDb}\n`)
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toMatchObject({ code: expect.stringMatching(/^.{5}-.{5}$/) })
    expect(users(plistDb)).toEqual([
      { login: 'bob', display_name: 'Bob "B" $(touch pwned) `id` O\'Doe' },
    ])
    expect(users(otherDb)).toEqual([])
    expect(users(join(dir, 'operator-shell.db'))).toEqual([])
    expect(readFileSync(sshLog, 'utf8')).toBe('gym-host.invalid\n')
  })

  it('follows secrets.env when it moves the database, as the server started by run-server.sh does', () => {
    writePlist({ env: { DATABASE_PATH: plistDb } })
    writeSecrets(`DATABASE_PATH='${otherDb}'\n`)
    const run = invite(['bob', 'Bob Doe'])
    expect(run.stderr).toContain(`invite: database ${otherDb}\n`)
    expect(run.status).toBe(0)
    expect(users(otherDb)).toEqual([{ login: 'bob', display_name: 'Bob Doe' }])
    expect(users(plistDb)).toEqual([])
  })

  it('resolves a relative path, and the default ./data/app.db, against the agent WorkingDirectory', () => {
    writePlist({ env: { DATABASE_PATH: './data/app.db' }, workingDirectory: join(dir, 'work') })
    expect(invite(['bob', 'Bob Doe']).status).toBe(0)
    writePlist({ workingDirectory: join(dir, 'work') })
    expect(invite(['carol', 'Carol Doe']).status).toBe(0)
    expect(users(otherDb)).toEqual([
      { login: 'bob', display_name: 'Bob Doe' },
      { login: 'carol', display_name: 'Carol Doe' },
    ])
    expect(users(plistDb)).toEqual([])
  })

  it('refuses, and writes nothing, when the database the server uses cannot be established', () => {
    const refusals: [string, () => void][] = [
      ['no path and no working directory', () => writePlist({})],
      [
        'a relative path and no working directory',
        () => writePlist({ env: { DATABASE_PATH: 'data/app.db' } }),
      ],
      [
        'secrets.env the server itself would refuse',
        () => {
          writePlist({ env: { DATABASE_PATH: plistDb } })
          writeSecrets(`DATABASE_PATH='${otherDb}'\n`, 0o644)
        },
      ],
    ]
    for (const [what, arrange] of refusals) {
      arrange()
      const run = invite(['bob', 'Bob Doe'])
      expect(run.status, what).not.toBe(0)
      expect(run.stdout, what).toBe('')
      expect(run.stderr, what).toMatch(/invite: |run-server: /)
    }
    expect(users(plistDb)).toEqual([])
    expect(users(otherDb)).toEqual([])
  })

  it('refuses a DATABASE_PATH that is set but empty, instead of using the default file', () => {
    // main.ts falls back to ./data/app.db only when the variable is unset. With an empty one the
    // server is on a temporary database, so the file at the default path is not the server's.
    const workingDirectory = join(dir, 'work')
    const empties: [string, () => void][] = [
      ['empty in the plist', () => writePlist({ env: { DATABASE_PATH: '' }, workingDirectory })],
      [
        'emptied by secrets.env',
        () => {
          writePlist({ env: { DATABASE_PATH: plistDb }, workingDirectory })
          writeSecrets("DATABASE_PATH=''\n")
        },
      ],
    ]
    for (const [what, arrange] of empties) {
      arrange()
      const run = invite(['bob', 'Bob Doe'])
      expect(run.stderr, what).toMatch(/invite: .*DATABASE_PATH is set but empty/)
      expect(run, what).toMatchObject({ status: 1, stdout: '' })
    }
    expect(users(otherDb)).toEqual([])
    expect(users(plistDb)).toEqual([])
  })

  it('checks its arguments before it contacts the host', () => {
    writePlist({ env: { DATABASE_PATH: plistDb } })
    for (const args of [
      [],
      ['bob'],
      ['bob', 'Bob Doe', 'stone'],
      ['bob', 'Bob Doe', ''],
      ['a', 'b', 'kg', 'x'],
    ]) {
      const run = invite(args)
      expect(run, args.join(' ')).toMatchObject({ status: 1, stdout: '' })
      expect(run.stderr, args.join(' ')).toMatch(/^Usage: /)
    }
    expect(existsSync(sshLog)).toBe(false)
    expect(users(plistDb)).toEqual([])
  })
})
