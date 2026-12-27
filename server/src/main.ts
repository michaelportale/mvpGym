import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createApp } from './app.ts'
import { signupLimitFrom } from './auth.ts'
import { openDatabase } from './db.ts'
import { stillsDirFrom } from './stills.ts'
import { takeWhoopConfig } from './whoop.ts'

const port = Number(process.env.PORT ?? 3000)
const host = process.env.HOST ?? '127.0.0.1'
const databasePath = process.env.DATABASE_PATH ?? './data/app.db'
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string }

// SQLite also creates WAL and shared-memory files beside the database.
process.umask(process.umask() | 0o077)
mkdirSync(dirname(databasePath), { recursive: true })
const { PASSKEY_RP_ID: rpId, PASSKEY_ORIGIN: origin } = process.env
if (Boolean(rpId) !== Boolean(origin)) {
  throw new Error('Set PASSKEY_RP_ID and PASSKEY_ORIGIN together')
}
// A malformed vault key, redirect URI or login list stops startup; incomplete settings only turn
// WHOOP off. The secret and vault key leave process.env once read, so child processes never
// inherit them (`ps eww` still shows the starting environment to the same user).
const whoop = takeWhoopConfig(process.env)
if (whoop.config === null && whoop.missing.length < 4) {
  console.warn(`WHOOP is off: set ${whoop.missing.join(', ')}`)
}
const signupAccountLimit = signupLimitFrom(process.env)
const db = openDatabase(databasePath)
let stopped = () => {}
const server = createApp({
  db,
  version,
  passkeys: rpId && origin ? { rpId, origin } : undefined,
  stillsDir: stillsDirFrom(process.env),
  whoop: { config: whoop.config },
  signupAccountLimit,
  onClosed: () => stopped(),
})

// Closing the database last, after the card worker's own connection, folds the write-ahead log into
// its file, so a stopped server leaves one file behind. Requests under way are cut off, as they
// always were: a write is answered only once it is stored, but a WHOOP sign-in being renewed at that
// moment can be lost, and is then connected again. It ends by the signal itself, as without this.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    stopped = () => {
      db.close()
      process.kill(process.pid, signal)
    }
    setTimeout(() => stopped(), 3_000)
    server.close()
    server.closeAllConnections()
  })

server.listen({ port, host }, () => {
  const address = server.address()
  if (address && typeof address !== 'string') {
    console.log(`mvpGym server listening on ${address.address}:${address.port}`)
  }
})
