import { SYNCED_TABLES, type SyncedTable, TABLE_ROWS } from './sync-wire.ts'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isKnownTable = (table: unknown): table is SyncedTable =>
  (SYNCED_TABLES as readonly unknown[]).includes(table)

/** `row` without the fields this build's schema does not know, or `row` itself if it has none. */
function knownFields(table: SyncedTable, row: unknown): unknown {
  const parsed = TABLE_ROWS[table].safeParse(row)
  if (parsed.success) return row
  const unknown = parsed.error.issues.filter((issue) => issue.code === 'unrecognized_keys')
  if (unknown.length === 0) return row
  const known: unknown = JSON.parse(JSON.stringify(row))
  for (const { path, keys } of unknown) {
    const holder = path.reduce<unknown>(
      (value, key) => (value as Record<PropertyKey, unknown> | undefined)?.[key],
      known,
    )
    if (isObject(holder)) for (const key of keys) delete holder[key]
  }
  return known
}

/**
 * Makes a pull page from a newer server readable by this build: it drops the fields and tables
 * added since, and says whether it dropped any. Row schemas are strict, so without this one added
 * field breaks every screen and edit that reads the row, and one added table stops all syncing.
 * An edit sends only the top-level fields it changes and the server keeps the rest, but a nested
 * object is sent whole, so a field left out inside one would be erased by the next edit of it. That
 * is why new data goes in new top-level fields (`synced-shape.test.ts` holds the list).
 * What this build knows is not touched, and the page is still validated after this.
 */
export function tolerantPage(body: unknown): { page: unknown; skipped: boolean } {
  if (!isObject(body) || !Array.isArray(body.changes)) return { page: body, skipped: false }
  let skipped = false
  const changes = body.changes.flatMap((change: unknown) => {
    if (!isObject(change) || typeof change.table !== 'string') return [change]
    const { table } = change
    if (!isKnownTable(table)) {
      skipped = true
      return []
    }
    const field = change.op === 'put' ? 'row' : 'archivedRow'
    if (!isObject(change[field])) return [change]
    const known = knownFields(table, change[field])
    if (known === change[field]) return [change]
    skipped = true
    return [{ ...change, [field]: known }]
  })
  return { page: { ...body, changes }, skipped }
}
