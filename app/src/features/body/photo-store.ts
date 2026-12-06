// Progress photos' index in the app's SQLite file (D19): phone-local, never synced, so no
// contract change. The image files themselves live in the app's documents folder (PhotoFiles).
import type { SqlDb } from '../../storage/sql-db.ts'

export interface Photo {
  id: string
  workoutId: string
  /** The workout's local day. */
  day: string
  /**
   * The kept file's name inside the photo folder (never a URI: the app's container path can
   * change between installs). Resolve it with PhotoFiles.uriOf.
   */
  file: string
  width: number
  height: number
  addedAtMs: number
}

export interface PhotoStore {
  list(): Photo[]
  add(photo: Photo): void
  get(id: string): Photo | null
  remove(id: string): void
}

type PhotoRecord = {
  id: string
  workout_id: string
  day: string
  path: string
  width: number
  height: number
  added_at: number
}

const fromRecord = (r: PhotoRecord): Photo => ({
  id: r.id,
  workoutId: r.workout_id,
  day: r.day,
  file: r.path,
  width: r.width,
  height: r.height,
  addedAtMs: r.added_at,
})

export function createPhotoStore(db: SqlDb): PhotoStore {
  db.exec(`CREATE TABLE IF NOT EXISTS local_photos (
    id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    day TEXT NOT NULL,
    path TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    added_at INTEGER NOT NULL
  )`)
  // Rows from before names-only stored an absolute file URI; keep just its last segment. The
  // column keeps its name so the table needs no rebuild.
  for (const r of db.all<{ id: string; path: string }>(
    "SELECT id, path FROM local_photos WHERE path LIKE '%/%'",
  ))
    db.run(
      'UPDATE local_photos SET path = ? WHERE id = ?',
      r.path.slice(r.path.lastIndexOf('/') + 1),
      r.id,
    )
  return {
    list: () => db.all<PhotoRecord>('SELECT * FROM local_photos ORDER BY added_at').map(fromRecord),
    add(p) {
      db.run(
        'INSERT INTO local_photos (id, workout_id, day, path, width, height, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        p.id,
        p.workoutId,
        p.day,
        p.file,
        p.width,
        p.height,
        p.addedAtMs,
      )
    },
    get(id) {
      const r = db.get<PhotoRecord>('SELECT * FROM local_photos WHERE id = ?', id)
      return r === undefined ? null : fromRecord(r)
    },
    remove(id) {
      db.run('DELETE FROM local_photos WHERE id = ?', id)
    },
  }
}
