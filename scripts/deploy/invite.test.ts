// invite.sh, run for real against a stand-in host: a temporary HOME with a launchd plist, a
// stub `ssh` that runs the remote script locally, and the repository as the "running release".
// Nothing here can reach a real host: the script runs from a temporary copy (so there is no
// .deploy.env), DEPLOY_HOST is a name that does not resolve, and `ssh` is the stub.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../server/src/db.ts'
import { createStandInHost, REPO, type StandInHost, skipWithoutZsh } from './stand-in-host.ts'

let host: StandInHost
let dir: string
let plistDb: string
let otherDb: string
let sshLog: string
const writePlist: StandInHost['writePlist'] = (agent) => host.writePlist(agent)
const writeSecrets: StandInHost['writeSecrets'] = (text, mode) => host.writeSecrets(text, mode)

function invite(args: string[]) {
  const run = spawnSync('zsh', [join(dir, 'repo/scripts/deploy/invite.sh'), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...host.env,
      DEPLOY_HOST: 'gym-host.invalid',
      // A DATABASE_PATH in the operator's own shell must not decide anything on the host.
      DATABASE_PATH: join(dir, 'operator-shell.db'),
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
  host = createStandInHost('gym-invite-sh-')
  dir = host.dir
  sshLog = join(dir, 'ssh.log')
  for (const folder of ['repo/scripts/deploy', 'work/data'])
    mkdirSync(join(dir, folder), { recursive: true })
  copyFileSync(join(REPO, 'scripts/deploy/invite.sh'), join(dir, 'repo/scripts/deploy/invite.sh'))
  // ssh joins its arguments with spaces and hands the line to the host's shell, as this does.
  writeFileSync(
    join(dir, 'bin/ssh'),
    `#!/bin/sh\nprintf '%s\\n' "$1" >> '${sshLog}'\nshift\nexec /bin/sh -c "$*"\n`,
    { mode: 0o755 },
  )
  plistDb = join(dir, 'plist.db')
  otherDb = join(dir, 'work/data/app.db')
  for (const file of [plistDb, otherDb, join(dir, 'operator-shell.db')]) openDatabase(file).close()
})
afterEach(() => host.remove())

describe.skipIf(skipWithoutZsh)('scripts/deploy/invite.sh against a stand-in host', () => {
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

  it('writes to the path it printed when secrets.env derives the path from the one it is given', () => {
    // Loaded once for the server, so loaded once here: a second pass would derive it again.
    const live = join(dir, 'plist-live.db')
    const twice = join(dir, 'plist-live-live.db')
    for (const file of [live, twice]) openDatabase(file).close()
    writePlist({ env: { DATABASE_PATH: plistDb } })
    // (the shell's own ${...}, kept out of a JS template)
    writeSecrets(`export DATABASE_PATH="$${'{DATABASE_PATH%.db}'}-live.db"\n`)
    const run = invite(['bob', 'Bob Doe'])
    expect(run.stderr).toContain(`invite: database ${live}\n`)
    expect(run.status).toBe(0)
    expect(users(live)).toEqual([{ login: 'bob', display_name: 'Bob Doe' }])
    expect(users(twice)).toEqual([])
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
