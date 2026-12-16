// nightly-backup.sh, run for real against a stand-in host (see stand-in-host.ts): the repository
// is the "running release", `age` is a stub, and the iCloud folder is a temporary one. What is
// checked here is which database gets backed up: the one the server itself opens.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../server/src/db.ts'
import { createStandInHost, REPO, type StandInHost, skipWithoutZsh } from './stand-in-host.ts'

const hosts: StandInHost[] = []
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove()
})

/** A database of this app whose contents say which file it is. */
function database(file: string, name: string) {
  mkdirSync(dirname(file), { recursive: true })
  const db = openDatabase(file)
  db.exec('CREATE TABLE which_file (name TEXT NOT NULL)')
  db.prepare('INSERT INTO which_file (name) VALUES (?)').run(name)
  db.close()
}

/**
 * A host in the layout deploy-server.sh describes, with a database at the fixed place the
 * backup script used to read (data/app.db in the gym-next folder) and one somewhere else.
 */
function standIn() {
  const host = createStandInHost('gym-backup-sh-')
  hosts.push(host)
  const fixed = join(host.gymNext, 'data/app.db')
  const moved = join(host.dir, 'elsewhere/moved.db')
  database(fixed, 'fixed')
  database(moved, 'moved')
  // The script's own Node, at the path it has always used.
  mkdirSync(join(host.gymNext, 'node/v24.22.1/bin'), { recursive: true })
  symlinkSync(process.execPath, join(host.gymNext, 'node/v24.22.1/bin/node'))
  const cloud = join(host.home, 'Library/Mobile Documents/com~apple~CloudDocs/gym-next-backups')
  mkdirSync(cloud, { recursive: true })
  writeFileSync(join(host.dir, 'recipients.txt'), 'age1standin\n')
  // age -R <recipients> -o <out> <in>: writes a file that starts as an age file does.
  writeFileSync(
    join(host.dir, 'bin/age'),
    `#!/bin/sh\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done\nprintf 'age-encryption.org/v1\\nstand-in\\n' > "$out"\n`,
    { mode: 0o755 },
  )
  const nightly = join(host.gymNext, 'backups/nightly')
  mkdirSync(nightly, { recursive: true })
  function backup() {
    const run = spawnSync('zsh', [join(REPO, 'scripts/deploy/nightly-backup.sh')], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...host.env,
        AGE: join(host.dir, 'bin/age'),
        BACKUP_AGE_RECIPIENTS: join(host.dir, 'recipients.txt'),
        // No desktop notification from a test run on a Mac.
        BACKUP_NOTIFY: '/usr/bin/true',
        // A DATABASE_PATH in the job's own environment is not the server's.
        DATABASE_PATH: join(host.dir, 'job-environment.db'),
      },
    })
    const snapshots = existsSync(nightly)
      ? readdirSync(nightly).filter((n) => n.endsWith('.db'))
      : []
    /** Which database the snapshots were taken from. */
    const backedUp = snapshots.map((name) => {
      const db = new DatabaseSync(join(nightly, name), { readOnly: true })
      try {
        return (db.prepare('SELECT name FROM which_file').get() as { name: string }).name
      } finally {
        db.close()
      }
    })
    return {
      status: run.status,
      output: run.stdout + run.stderr,
      backedUp,
      cloud: readdirSync(cloud),
      confirmed: existsSync(join(host.gymNext, 'backups/icloud-last-ok')),
    }
  }
  return { host, fixed, moved, backup }
}

describe.skipIf(skipWithoutZsh)('scripts/deploy/nightly-backup.sh against a stand-in host', () => {
  it('backs up data/app.db on a host in the standard layout, as it always has', () => {
    const { host, fixed, backup } = standIn()
    host.writePlist({ workingDirectory: host.gymNext })
    const run = backup()
    expect(run.output).toContain(`(database ${fixed})`)
    expect(run).toMatchObject({ status: 0, backedUp: ['fixed'], confirmed: true })
    expect(run.cloud).toEqual([expect.stringMatching(/^gym-next-.*\.db\.age$/)])
    // The first line is the one a deploy prints: it names the snapshot and its source.
    expect(run.output.split('\n')[0]).toMatch(/ backup ok: .*\.db \(database .*\)$/)
  })

  it('backs up the database the server uses when the agent names another file', () => {
    const { host, moved, backup } = standIn()
    host.writePlist({ env: { DATABASE_PATH: moved }, workingDirectory: host.gymNext })
    const run = backup()
    expect(run.output).toContain(`(database ${moved})`)
    expect(run).toMatchObject({ status: 0, backedUp: ['moved'], confirmed: true })
  })

  it('follows secrets.env when it moves the database, as the server started by run-server.sh does', () => {
    const { host, fixed, moved, backup } = standIn()
    host.writePlist({ env: { DATABASE_PATH: fixed } })
    host.writeSecrets(`DATABASE_PATH='${moved}'\n`)
    expect(backup()).toMatchObject({ status: 0, backedUp: ['moved'] })
  })

  it('resolves a relative path, and the default ./data/app.db, against the agent WorkingDirectory', () => {
    const agents: Record<string, string>[] = [{ DATABASE_PATH: './data/app.db' }, {}]
    for (const env of agents) {
      const { host, backup } = standIn()
      const work = join(host.dir, 'work')
      database(join(work, 'data/app.db'), 'work')
      host.writePlist({ env, workingDirectory: work })
      expect(backup(), JSON.stringify(env)).toMatchObject({ status: 0, backedUp: ['work'] })
    }
  })

  it('on an agent that still starts Node directly, reads the plist and not secrets.env', () => {
    // Before run-server.sh the agent ran Node itself, and nothing loaded secrets.env.
    const { host, fixed, moved, backup } = standIn()
    host.writePlist({ program: process.execPath, env: { DATABASE_PATH: moved } })
    host.writeSecrets(`DATABASE_PATH='${fixed}'\n`)
    expect(backup()).toMatchObject({ status: 0, backedUp: ['moved'] })
  })

  it('fails, and takes no snapshot, when the database the server uses cannot be established', () => {
    const refusals: [string, (at: ReturnType<typeof standIn>) => void][] = [
      ['no path and no working directory', ({ host }) => host.writePlist({})],
      [
        'a relative path and no working directory',
        ({ host }) => host.writePlist({ env: { DATABASE_PATH: 'data/app.db' } }),
      ],
      [
        'a path that is set but empty',
        ({ host }) =>
          host.writePlist({ env: { DATABASE_PATH: '' }, workingDirectory: host.gymNext }),
      ],
      [
        'secrets.env the server itself would refuse',
        ({ host, fixed, moved }) => {
          host.writePlist({ env: { DATABASE_PATH: fixed } })
          host.writeSecrets(`DATABASE_PATH='${moved}'\n`, 0o644)
        },
      ],
      [
        'an agent with no Node to ask',
        ({ host, fixed }) => host.writePlist({ env: { GYM_NEXT_NODE: '', DATABASE_PATH: fixed } }),
      ],
      [
        'a file that is not there',
        ({ host }) => host.writePlist({ env: { DATABASE_PATH: join(host.dir, 'typo.db') } }),
      ],
    ]
    for (const [what, arrange] of refusals) {
      const at = standIn()
      arrange(at)
      const run = at.backup()
      expect(run.output, what).toContain('FAILED: ')
      expect(run, what).toMatchObject({ status: 1, backedUp: [], cloud: [], confirmed: false })
      expect(existsSync(join(at.host.dir, 'typo.db')), what).toBe(false)
    }
  })
})
