import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'
import { HttpError } from './http.ts'
import { MAX_PASSWORD_BYTES } from './secrets.ts'

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) throw new HttpError(400, 'password_pipe_required')

  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = chunk as Buffer
    bytes += buffer.length
    if (bytes > MAX_PASSWORD_BYTES + 2) throw new HttpError(400, 'invalid_input')
    chunks.push(buffer)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(Buffer.concat(chunks))
      .replace(/\r?\n$/, '')
  } catch {
    throw new HttpError(400, 'invalid_input')
  }
}

const [, , login, displayName, unit, ...extra] = process.argv
const path = process.env.DATABASE_PATH
if (
  !path ||
  !login ||
  !displayName ||
  extra.length > 0 ||
  (unit !== undefined && unit !== 'kg' && unit !== 'lb')
) {
  console.error(
    'Usage: DATABASE_PATH=<file> node server/src/provision.ts <login> <display-name> [kg|lb] (password on stdin)',
  )
  process.exitCode = 1
} else {
  try {
    const password = await readPassword()
    // SQLite also creates WAL and shared-memory files beside the database.
    process.umask(process.umask() | 0o077)
    mkdirSync(dirname(path), { recursive: true })
    const db = openDatabase(path)
    try {
      const result = await createAuth(db).provision({ login, displayName, password, unit })
      console.log(JSON.stringify(result))
    } finally {
      db.close()
    }
  } catch (error) {
    const reason = error instanceof HttpError ? ` (${error.code})` : ''
    console.error(`Account provisioning failed${reason}.`)
    process.exitCode = 1
  }
}
