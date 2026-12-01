import { DatabaseSync } from 'node:sqlite'
import { CATALOGUE } from '@gym-next/core'
import { AUTH_SCHEMA } from './auth-schema.ts'
import { PASSKEY_SCHEMA } from './passkey-schema.ts'

export function transaction<T>(
  db: DatabaseSync,
  run: () => T,
  mode: 'read' | 'write' = 'write',
): T {
  db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

// JSON preserves the offline row shape. Generated columns index its relationships without
// duplicating editable fields. Owner-scoped keys allow independent client-generated IDs.
function trainingTable(name: string, columns = ''): string {
  const requiredOwner = name === 'exercises' ? '' : 'NOT NULL'
  return `CREATE TABLE ${name} (
    id TEXT NOT NULL,
    owner_id TEXT ${requiredOwner} REFERENCES users(id),
    body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body,'$.id') IS id),
    deleted_at TEXT,
    ${columns}
    UNIQUE(owner_id, id)
  ) STRICT;`
}
function childFields(parent: 'routine' | 'workout'): string {
  return `${parent}_id TEXT GENERATED ALWAYS AS (body ->> '$.${parent}Id') STORED NOT NULL,
    exercise_id TEXT GENERATED ALWAYS AS (body ->> '$.exerciseId') STORED NOT NULL,
    position INTEGER GENERATED ALWAYS AS (body ->> '$.position') STORED NOT NULL CHECK(position >= 0),
    FOREIGN KEY(owner_id,${parent}_id) REFERENCES ${parent}s(owner_id,id),`
}

function migrate(db: DatabaseSync): void {
  const version = schemaVersion(db)
  if (version === 1) return
  if (version !== 0) throw new Error(`Unsupported database schema version ${version}`)
  db.exec(AUTH_SCHEMA)
  db.exec(PASSKEY_SCHEMA)
  db.exec(trainingTable('exercises'))
  db.exec('CREATE UNIQUE INDEX catalogue_id ON exercises(id) WHERE owner_id IS NULL')
  db.exec(trainingTable('routines'))
  db.exec(
    trainingTable(
      'workouts',
      `routine_id TEXT GENERATED ALWAYS AS (body ->> '$.routineId') STORED,
    FOREIGN KEY(owner_id,routine_id) REFERENCES routines(owner_id,id),`,
    ),
  )
  db.exec(trainingTable('sets', childFields('workout')))
  db.exec(trainingTable('routine_items', childFields('routine')))
  db.exec(`
    CREATE INDEX sets_in_workout ON sets(owner_id,workout_id,position,id);
    CREATE INDEX items_in_routine ON routine_items(owner_id,routine_id,position,id);
    CREATE TABLE changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id),
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      op TEXT NOT NULL CHECK(op IN ('put','delete'))
    ) STRICT;
    CREATE INDEX user_changes ON changes(user_id,seq);
    CREATE VIEW settings AS
      SELECT
        id,
        id AS owner_id,
        json_object('id', id, 'displayName', display_name, 'unit', unit) AS body,
        NULL AS deleted_at
      FROM users;
    CREATE TRIGGER initial_settings AFTER INSERT ON users
      BEGIN
        INSERT INTO changes (user_id, table_name, row_id, op)
        VALUES (NEW.id, 'settings', NEW.id, 'put');
      END;
    CREATE TABLE mutations (
      user_id TEXT NOT NULL REFERENCES users(id),
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      args TEXT NOT NULL,
      applied_seq INTEGER NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY(user_id,id)
    ) STRICT;
  `)
  const seed = db.prepare('INSERT INTO exercises (id,body) VALUES (?,?)')
  for (const exercise of CATALOGUE) seed.run(exercise.id, JSON.stringify(exercise))
  db.exec('PRAGMA user_version = 1')
}

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    transaction(db, () => migrate(db))
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
