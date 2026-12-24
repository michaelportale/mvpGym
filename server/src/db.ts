import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { CATALOGUE, uuidv7 } from '@mvpgym/core'
import { AUTH_SCHEMA } from './auth-schema.ts'
import { HttpError } from './http.ts'
import { PASSKEY_SCHEMA } from './passkey-schema.ts'

/** SQLite's "unable to open database file": with mode=rw, the file is not there. */
const SQLITE_CANTOPEN = 14

export function transaction<T>(
  db: DatabaseSync,
  run: () => T,
  mode: 'read' | 'write' = 'write',
): T {
  // Join an enclosing transaction (for example a passkey login that issues a session).
  if (db.isTransaction) return run()
  db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    // SQLite may already have rolled back (disk full, I/O); a second ROLLBACK would throw and
    // replace the real error.
    if (db.isTransaction) db.exec('ROLLBACK')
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

function migrateToV1(db: DatabaseSync): void {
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
}

function dayColumn(): string {
  return `day TEXT GENERATED ALWAYS AS (body ->> '$.day') STORED NOT NULL,`
}

/**
 * Contract v2: stations, body and nutrition tables, the per-user plan row, and settings fields
 * kept in `users.preferences`. Existing bodies are not rewritten: new fields have defaults.
 */
function migrateToV2(db: DatabaseSync): void {
  const jsonObject = (column: string) =>
    `${column} TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(${column}) AND json_type(${column}) = 'object')`
  db.exec(`ALTER TABLE users ADD COLUMN ${jsonObject('preferences')}`)
  db.exec(`ALTER TABLE users ADD COLUMN ${jsonObject('plan_body')}`)
  db.exec(`
    DROP VIEW settings;
    CREATE VIEW settings AS
      SELECT
        id,
        id AS owner_id,
        json_set(preferences, '$.id', id, '$.displayName', display_name, '$.unit', unit) AS body,
        NULL AS deleted_at
      FROM users;
    CREATE VIEW plan AS
      SELECT id, id AS owner_id, json_set(plan_body, '$.id', id) AS body, NULL AS deleted_at
      FROM users;
    DROP TRIGGER initial_settings;
    CREATE TRIGGER initial_rows AFTER INSERT ON users
      BEGIN
        INSERT INTO changes (user_id, table_name, row_id, op)
        VALUES (NEW.id, 'settings', NEW.id, 'put'), (NEW.id, 'plan', NEW.id, 'put');
      END;
    INSERT INTO changes (user_id, table_name, row_id, op)
      SELECT id, 'plan', id, 'put' FROM users ORDER BY created_at, id;
  `)
  db.exec(trainingTable('stations'))
  db.exec(trainingTable('supplements'))
  for (const table of ['weigh_ins', 'measurements', 'nutrition_days']) {
    db.exec(trainingTable(table, dayColumn()))
    // One live row per day; the mutations converge on it, this is the backstop.
    db.exec(
      `CREATE UNIQUE INDEX ${table}_live_day ON ${table}(owner_id, day) WHERE deleted_at IS NULL`,
    )
  }
}

/**
 * Contract v3: agent tokens, attribution and before-values for revert, the audit log, disabled
 * accounts, session last use, and the empty WHOOP token vault (no behaviour yet).
 */
function migrateToV3(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE users ADD COLUMN disabled_at TEXT;
    ALTER TABLE sessions ADD COLUMN last_used_at TEXT;
    CREATE TABLE api_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      scopes TEXT NOT NULL CHECK(json_valid(scopes) AND json_type(scopes) = 'array'),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    ) STRICT;
    CREATE INDEX api_tokens_by_user ON api_tokens(user_id, created_at);
    ALTER TABLE mutations ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'session'
      CHECK(actor_kind IN ('session', 'token'));
    ALTER TABLE mutations ADD COLUMN token_id TEXT REFERENCES api_tokens(id);
    ALTER TABLE mutations ADD COLUMN applied_at TEXT;
    ALTER TABLE mutations ADD COLUMN reverted_at TEXT;
    CREATE INDEX token_mutations ON mutations(user_id, actor_kind, applied_seq);
    CREATE TABLE mutation_effects (
      user_id TEXT NOT NULL,
      mutation_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      before_body TEXT CHECK(before_body IS NULL OR json_valid(before_body)),
      before_deleted_at TEXT,
      PRIMARY KEY(user_id, mutation_id, ord),
      UNIQUE(user_id, mutation_id, table_name, row_id),
      FOREIGN KEY(user_id, mutation_id) REFERENCES mutations(user_id, id)
    ) STRICT;
    CREATE INDEX changes_by_row ON changes(user_id, table_name, row_id, seq);
    CREATE TABLE audit_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail) AND json_type(detail) = 'object')
    ) STRICT;
    CREATE INDEX audit_by_user ON audit_events(user_id, seq);
    CREATE TABLE whoop_tokens (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      nonce BLOB NOT NULL,
      ciphertext BLOB NOT NULL,
      tag BLOB NOT NULL,
      key_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `)
}

/**
 * Contract v3, friends (F13): mutual friendships (one row per pair, low user id first), the
 * precomputed card a friend may read, and short-lived single-use codes kept only as hashes.
 */
function migrateToV4(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE friendships (
      id TEXT PRIMARY KEY,
      user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'accepted' CHECK(status IN ('pending', 'accepted')),
      created_at TEXT NOT NULL,
      CHECK(user_a < user_b),
      UNIQUE(user_a, user_b)
    ) STRICT;
    CREATE INDEX friendships_by_b ON friendships(user_b);
    CREATE TABLE friend_cards (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      card TEXT NOT NULL CHECK(json_valid(card) AND json_type(card) = 'object'),
      computed_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE friend_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    ) STRICT;
    CREATE INDEX friend_codes_by_user ON friend_codes(user_id);
  `)
}

/**
 * Contract v5: the optional reason an agent (or the owner) gave for a mutation, shown in agent
 * review. Its own column because `args` is re-parsed and compared on idempotent retry, `result`
 * is the receipt, and the audit log is capped. Existing mutations keep null.
 */
function migrateToV5(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE mutations ADD COLUMN reason TEXT
      CHECK(reason IS NULL OR length(reason) BETWEEN 1 AND 280);
  `)
}

/**
 * Contract v7 (step 3b): gyms. A station's `gymId` and the settings' `currentGymId` live in JSON
 * bodies, so only the table is new. Each user who already has stations gets one gym, "My gym",
 * and their live stations point at it; archived stations and users without stations are left
 * alone. The gym and the moved stations enter the change feed, gym first, so devices pull them.
 * Reading a null `gymId` as "any gym" keeps this reversible: dropping the gym frees its stations.
 */
function migrateToV6(db: DatabaseSync): void {
  db.exec(trainingTable('gyms'))
  const owners = db
    .prepare('SELECT DISTINCT owner_id FROM stations WHERE deleted_at IS NULL ORDER BY owner_id')
    .all()
  const stationIds = db.prepare(
    'SELECT id FROM stations WHERE owner_id=? AND deleted_at IS NULL ORDER BY id',
  )
  const addGym = db.prepare('INSERT INTO gyms(owner_id,id,body) VALUES(?,?,?)')
  const moveStations = db.prepare(
    "UPDATE stations SET body = json_set(body, '$.gymId', ?) WHERE owner_id=? AND deleted_at IS NULL",
  )
  const changed = db.prepare('INSERT INTO changes(user_id,table_name,row_id,op) VALUES(?,?,?,?)')
  const now = Date.now()
  for (const { owner_id } of owners) {
    const owner = String(owner_id)
    const gymId = uuidv7(now, randomBytes(10))
    addGym.run(owner, gymId, JSON.stringify({ id: gymId, name: 'My gym', note: null }))
    changed.run(owner, 'gyms', gymId, 'put')
    moveStations.run(gymId, owner)
    for (const { id } of stationIds.all(owner)) changed.run(owner, 'stations', String(id), 'put')
  }
}

/**
 * Contract v8 (step 4b): goals. Only the table is new; the settings' `profile` lives in the JSON
 * body and reads as unanswered where absent. No row is written and nothing enters the change
 * feed, so the upgrade is invisible to devices until a goal is made.
 */
function migrateToV7(db: DatabaseSync): void {
  db.exec(trainingTable('goals'))
}

/**
 * Contract v9 (step 5a): cardio sessions. Only the table is new. No row is written and nothing
 * enters the change feed, so the upgrade is invisible to devices until a session is logged.
 */
function migrateToV8(db: DatabaseSync): void {
  db.exec(trainingTable('cardio_sessions'))
}

/**
 * Contract v11 (step 7c): plan versions. Only the table is new. No row is written and nothing
 * enters the change feed, so the upgrade is invisible to devices until a plan is made.
 */
function migrateToV9(db: DatabaseSync): void {
  db.exec(trainingTable('plan_versions'))
}

/**
 * Contract v12 (step 8b, D35): coach proposals. Only the table is new. No row is written and
 * nothing enters the change feed, so the upgrade is invisible to devices until one is proposed.
 */
function migrateToV10(db: DatabaseSync): void {
  db.exec(trainingTable('proposals'))
}

/**
 * Setup codes: an account the operator invited has no password yet, and its one unused code
 * lets its owner choose one (`invite` and `setUp` in auth.ts). One row per account at most; only
 * the code's hash is kept. Additive: no existing row changes and nothing enters the change feed,
 * so devices never see it.
 */
function migrateToV11(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE setup_codes (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    ) STRICT;
  `)
}

/**
 * A storage limit the operator set for one account; null means the server's default
 * (`storage-budget.ts`). Additive: devices never see it.
 */
function migrateToV12(db: DatabaseSync): void {
  db.exec('ALTER TABLE users ADD COLUMN storage_limit_bytes INTEGER CHECK(storage_limit_bytes > 0)')
}

const MIGRATIONS = [
  migrateToV1,
  migrateToV2,
  migrateToV3,
  migrateToV4,
  migrateToV5,
  migrateToV6,
  migrateToV7,
  migrateToV8,
  migrateToV9,
  migrateToV10,
  migrateToV11,
  migrateToV12,
]
export const SCHEMA_VERSION = MIGRATIONS.length

/** Upgrade step by step to `target` (tests stop early to seed an older schema). */
export function migrate(db: DatabaseSync, target = SCHEMA_VERSION): void {
  const version = schemaVersion(db)
  if (!Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION)
    throw new Error(`Unsupported database schema version ${version}`)
  for (let next = version; next < target; next += 1) {
    MIGRATIONS[next]?.(db)
    db.exec(`PRAGMA user_version = ${next + 1}`)
  }
}

/**
 * For an operator command working beside a running server: opens the database that is already
 * at `path`, for writing, and nothing else. It never creates a file (a mistyped path) and never
 * migrates one (that is the server's to do at its own start). The caller checks the schema
 * version on this same handle, inside its write transaction, so the file it checked is the file
 * it writes: a path checked on one handle and reopened could be another file by then.
 */
export function openExistingDatabase(path: string): DatabaseSync {
  let db: DatabaseSync
  try {
    // The server hands its path to the filesystem as written, which follows a symlink before
    // it applies a ".." after it. A file URL folds ".." away as text first, and so can name
    // another file. Resolve the path as the filesystem does, then build the URL from that.
    const real = realpathSync.native(path)
    // mode=rw: read and write, never create.
    db = new DatabaseSync(`${pathToFileURL(real).href}?mode=rw`)
  } catch (error) {
    const { code, errcode } = error as { code?: unknown; errcode?: unknown }
    if (code === 'ENOENT' || code === 'ENOTDIR' || errcode === SQLITE_CANTOPEN)
      throw new HttpError(404, 'database_not_found')
    throw error
  }
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA foreign_keys = ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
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
