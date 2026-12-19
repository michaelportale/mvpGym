// restore-drill.sh, run for real with the real `age` and throwaway keys made here, against a
// temporary HOME whose iCloud folder holds encrypted copies of a fresh database of this app.
// The clipboard is a file, through stand-in pbpaste and pbcopy.
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase, schemaVersion } from '../../server/src/db.ts'
import { REPO, skipWithoutZsh } from './stand-in-host.ts'

// The drill needs the real age to prove anything. CI installs it, so there a missing age fails
// these tests instead of skipping them unseen.
const skipWithoutAge = spawnSync('age-keygen', ['--version']).status !== 0 && !process.env.CI

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`)
  return result.stdout
}

/** A throwaway age key pair. */
function keyPair(dir: string, name: string) {
  const file = join(dir, `${name}.key`)
  run('age-keygen', ['-o', file])
  const secret = readFileSync(file, 'utf8')
    .split('\n')
    .find((line) => line.startsWith('AGE-SECRET-KEY-'))
  if (!secret) throw new Error('age-keygen wrote no secret key')
  return { secret, recipient: run('age-keygen', ['-y', file]).trim() }
}

function setUp() {
  const dir = mkdtempSync(join(tmpdir(), 'gym-restore-drill-'))
  dirs.push(dir)
  const home = join(dir, 'home')
  const cloud = join(home, 'Library/Mobile Documents/com~apple~CloudDocs/gym-next-backups')
  const temp = join(dir, 'tmp')
  const bin = join(dir, 'bin')
  for (const folder of [cloud, temp, bin]) mkdirSync(folder, { recursive: true })

  const clipboard = join(dir, 'clipboard')
  writeFileSync(join(bin, 'pbpaste'), `#!/bin/sh\ncat "${clipboard}"\n`, { mode: 0o755 })
  writeFileSync(join(bin, 'pbcopy'), `#!/bin/sh\ncat > "${clipboard}"\n`, { mode: 0o755 })

  const key = keyPair(dir, 'backup')
  const other = keyPair(dir, 'other')

  const plain = join(dir, 'app.db')
  const db = openDatabase(plain)
  const version = schemaVersion(db)
  db.close()

  /** An encrypted copy in the iCloud folder, `age` seconds old. */
  function backup(name: string, recipient: string, ageSeconds: number) {
    const file = join(cloud, name)
    run('age', ['-r', recipient, '-o', file, plain])
    const when = Date.now() / 1000 - ageSeconds
    utimesSync(file, when, when)
    return file
  }

  function drill(clip: string, args: string[] = []) {
    writeFileSync(clipboard, clip)
    const result = spawnSync('zsh', [join(REPO, 'scripts/deploy/restore-drill.sh'), ...args], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        HOME: home,
        TMPDIR: temp,
        PBPASTE: join(bin, 'pbpaste'),
        PBCOPY: join(bin, 'pbcopy'),
      },
    })
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      clipboard: readFileSync(clipboard, 'utf8'),
      leftInTemp: readdirSync(temp),
    }
  }

  return { key, other, version, backup, drill }
}

describe.skipIf(skipWithoutZsh || skipWithoutAge)('scripts/deploy/restore-drill.sh', () => {
  it('decrypts the newest backup with the key on the clipboard and prints only the two lines', () => {
    const { key, other, version, backup, drill } = setUp()
    // An older copy the backup key cannot open: picking it instead of the newest would fail.
    backup('gym-next-20260101T000000Z.db.age', other.recipient, 3600)
    backup('gym-next-20260102T000000Z.db.age', key.recipient, 60)
    const run = drill(`${key.secret}\n`)
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(run.stdout).toBe(`  "integrity": "ok",\n  "schemaVersion": ${version},\n`)
    expect(run).toMatchObject({ clipboard: '', leftInTemp: [] })
  })

  it('checks the file it is given instead of the newest', () => {
    const { key, other, version, backup, drill } = setUp()
    const named = backup('gym-next-20260101T000000Z.db.age', key.recipient, 3600)
    backup('gym-next-20260102T000000Z.db.age', other.recipient, 60)
    const run = drill(key.secret, [named])
    expect(run.status).toBe(0)
    expect(run.stdout).toContain(`"schemaVersion": ${version}`)
    expect(run).toMatchObject({ clipboard: '', leftInTemp: [] })
  })

  it('fails on the wrong key without printing it, and still cleans up', () => {
    const { key, other, backup, drill } = setUp()
    backup('gym-next-20260102T000000Z.db.age', key.recipient, 60)
    const run = drill(`${other.secret}\n`)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('restore-drill: decrypt failed')
    expect(run.stdout).toBe('')
    expect(run.stdout + run.stderr).not.toContain(other.secret)
    expect(run).toMatchObject({ clipboard: '', leftInTemp: [] })
  })

  it('refuses a clipboard that is not an age key before decrypting anything', () => {
    const { key, backup, drill } = setUp()
    backup('gym-next-20260102T000000Z.db.age', key.recipient, 60)
    // What the clipboard held when the command was pasted after copying the key.
    const run = drill('scripts/deploy/restore-drill.sh\n')
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('the clipboard is not an age key')
    expect(run.stdout).toBe('')
    expect(run).toMatchObject({ clipboard: '', leftInTemp: [] })
  })
})
