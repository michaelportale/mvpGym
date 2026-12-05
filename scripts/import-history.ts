// Imports a workout CSV export (Strong, Hevy, FitNotes, Gravl or generic) into your account
// through the HTTP API, with the same planner the app uses. Previews by default; --write imports.
// Usage: node scripts/import-history.ts <baseUrl> <login> <app> <file.csv> [--unit kg|lb] [--write]
// The password is read from stdin. Times are read in this machine's time zone (TZ).

import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  assembleWorkouts,
  CATALOGUE,
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  login,
  parseWorkoutCsv,
  planImport,
  type SyncEngine,
  uuidv7,
} from '@gym-next/core'

const MAX_PASSWORD_BYTES = 1024

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('password_pipe_required')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = chunk as Buffer
    bytes += buffer.length
    if (bytes > MAX_PASSWORD_BYTES) throw new Error('invalid_input')
    chunks.push(buffer)
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Buffer.concat(chunks))
    .replace(/\r?\n$/, '')
}

class StepError extends Error {}

/** This machine's UTC offset at local noon on `date`, so DST changes are honoured. */
const offsetOn = (date: string) => -new Date(`${date}T12:00:00`).getTimezoneOffset()

async function importHistory(opts: {
  baseUrl: string
  user: string
  app: string
  file: string
  unit: 'kg' | 'lb'
  write: boolean
}): Promise<void> {
  let step = 'read'
  try {
    const parsed = parseWorkoutCsv(readFileSync(opts.file, 'utf8'), {
      app: opts.app,
      defaultUnit: opts.unit,
    })
    step = 'login'
    const session = await login({
      baseUrl: opts.baseUrl,
      fetch,
      login: opts.user,
      password: await readPassword(),
      device: 'gym-import',
    })
    step = 'pull'
    const engine: SyncEngine = createSyncEngine({
      storage: createMemoryReplicaStorage(),
      transport: createHttpTransport({ baseUrl: opts.baseUrl, token: () => session.token, fetch }),
      now: () => Date.now(),
      random: () => randomBytes(10),
    })
    if (engine.bindUser(session.userId) !== 'ok') throw new StepError('pull')
    if ((await engine.sync()).outcome !== 'synced') throw new StepError('pull')
    const view = engine.view()
    const own = view.list('exercises') as { id: string; name: string }[]
    step = 'plan'
    const { preview, mutations } = planImport(parsed.sessions, {
      exercises: [...CATALOGUE, ...own],
      existing: assembleWorkouts(view.list('workouts'), view.list('sets')),
      hash: (key) => createHash('sha256').update(key).digest(),
      newId: () => uuidv7(Date.now(), randomBytes(10)),
      offsetMinutes: offsetOn,
    })
    console.log(
      `new ${preview.new}, duplicate ${preview.duplicate}, conflict ${preview.conflict}, warnings ${parsed.warnings.length}`,
    )
    for (const warning of parsed.warnings)
      console.log(`warning: row ${warning.row} ${warning.code}`)
    for (const key of preview.conflicts) console.log(`conflict: ${key}`)
    for (const exercise of preview.exercises) {
      if (exercise.create && exercise.sameAs === undefined)
        console.log(`create: ${exercise.source}`)
    }
    if (!opts.write) {
      console.log('preview only; run again with --write to import')
      return
    }
    if (preview.new === 0) {
      console.log('nothing to import')
      return
    }
    step = 'write'
    for (const { name, args } of mutations) engine.mutate(name, args)
    const report = await engine.sync()
    if (
      report.outcome !== 'synced' ||
      report.quarantined.length > 0 ||
      engine.pending().length > 0
    ) {
      throw new StepError('sync')
    }
    console.log(`imported ${preview.new} workouts`)
  } catch (error) {
    throw error instanceof StepError ? error : new StepError(step)
  }
}

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--') && arg !== '--unit'))
const unitAt = args.indexOf('--unit')
const unit = unitAt === -1 ? 'kg' : args[unitAt + 1]
const positional = args.filter(
  (arg, i) => !arg.startsWith('--') && (unitAt === -1 || i !== unitAt + 1),
)
const [baseUrl, user, app, file, ...extra] = positional
const known = [...flags].every((flag) => flag === '--write')
if (
  !baseUrl ||
  !user ||
  !app ||
  !file ||
  extra.length > 0 ||
  !known ||
  (unit !== 'kg' && unit !== 'lb')
) {
  console.error(
    'Usage: node scripts/import-history.ts <baseUrl> <login> <app> <file.csv> [--unit kg|lb] [--write] (password on stdin)',
  )
  process.exitCode = 1
} else {
  try {
    await importHistory({ baseUrl, user, app, file, unit, write: flags.has('--write') })
  } catch (error) {
    console.error(`import failed: ${error instanceof StepError ? error.message : 'unknown'}`)
    process.exitCode = 1
  }
}
