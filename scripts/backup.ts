import { readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SNAPSHOT = /^gym-next-\d{8}T\d{6}Z\.db$/
export const DEFAULT_KEEP = 30

export function snapshotName(now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
  return `gym-next-${stamp}.db`
}

/**
 * Writes a consistent copy of `databasePath` into `destinationDir`, then prunes the oldest
 * snapshots beyond `keep`. `VACUUM INTO` reads one committed WAL snapshot, so a server writing
 * concurrently cannot tear the copy; the temp-then-rename keeps sync clients from uploading a
 * half-written file.
 */
export function backupDatabase(opts: {
  databasePath: string
  destinationDir: string
  now: Date
  keep: number
}): { file: string; pruned: string[] } {
  const { databasePath, destinationDir, now, keep } = opts
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError('keep must be a positive integer')
  if (!statSync(destinationDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`backup destination is not an existing directory: ${destinationDir}`)
  }
  if (!statSync(databasePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`source database not found: ${databasePath}`)
  }

  const name = snapshotName(now)
  const file = join(destinationDir, name)
  const tmp = join(destinationDir, `.tmp-${name}`)
  rmSync(tmp, { force: true })
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare('VACUUM INTO ?').run(tmp)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  } finally {
    db.close()
  }
  renameSync(tmp, file)

  const snapshots = readdirSync(destinationDir)
    .filter((n) => SNAPSHOT.test(n))
    .sort()
  const pruned = snapshots.slice(0, Math.max(0, snapshots.length - keep)).map((n) => {
    const path = join(destinationDir, n)
    rmSync(path)
    return path
  })
  return { file, pruned }
}

if (import.meta.main) {
  const databasePath = process.env.DATABASE_PATH
  const destinationDir = process.env.BACKUP_DIR
  const keep =
    process.env.BACKUP_KEEP === undefined ? DEFAULT_KEEP : Number(process.env.BACKUP_KEEP)
  if (!databasePath || !destinationDir) {
    console.error(
      'Usage: DATABASE_PATH=<db> BACKUP_DIR=<dir> [BACKUP_KEEP=30] node scripts/backup.ts',
    )
    process.exitCode = 1
  } else {
    try {
      const { file, pruned } = backupDatabase({
        databasePath,
        destinationDir,
        now: new Date(),
        keep,
      })
      console.log(`backup ok: ${file}`)
      for (const path of pruned) console.log(`pruned: ${path}`)
    } catch (error) {
      console.error(`backup failed: ${error instanceof Error ? error.message : error}`)
      process.exitCode = 1
    }
  }
}
