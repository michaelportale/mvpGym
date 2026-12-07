// Imports training history into your account through the HTTP API, with the same planner the app
// uses. Two sources:
//
//   CSV export (Strong, Hevy, FitNotes, Gravl or generic); previews by default, --write imports:
//     node scripts/import-history.ts <baseUrl> <login> <app> <file.csv> [--unit kg|lb] [--write]
//   Markdown training notes (a folder, read recursively); a dry run by default needs no server:
//     node scripts/import-history.ts --markdown <dir> [--map <file.json>]
//         [--apply --server <baseUrl> --login <name> [--allow-same-day]]
//
// The password is never taken from argv: it is prompted for without echo on a terminal, or read
// from piped stdin. CSV times are read in this machine's time zone (TZ); markdown notes use the zone
// in their frontmatter or row, else TZ. Re-running an import is a no-op: workout ids derive from
// each session's source key and a day with a weigh-in is left alone. A markdown session whose
// local date already has another workout on the account is skipped unless --allow-same-day.
// Each workout goes to the server in its own push, which the server applies in one transaction,
// so a failure part way leaves whole workouts only and a rerun adds the rest.
// The --map file is JSON: { "source name": "exercise-id" | { "exerciseId": id } | { "sameAs": name } }.

import { createHash, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  assembleWorkouts,
  CATALOGUE,
  closeMatches,
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  type ExerciseMapping,
  type ImportMutation,
  importWorkoutId,
  LoginError,
  localDayOf,
  login,
  MAX_PUSH_BATCH,
  type MarkdownImport,
  normalize,
  parseMarkdownNotes,
  parseWorkoutCsv,
  planImport,
  planWeighIns,
  type SyncEngine,
  type TrainingMutationName,
  uuidv7,
} from '@gym-next/core'

const MAX_PASSWORD_BYTES = 1024

/** Prompts on stderr and reads one line from the terminal without echoing it. */
function promptHidden(prompt: string): Promise<string> {
  const stdin = process.stdin
  process.stderr.write(prompt)
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = () => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stderr.write('\n')
    }
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          finish()
          resolve(value)
          return
        }
        if (char === '\u0003') {
          finish()
          reject(new Error('cancelled'))
          return
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else value += char
        if (Buffer.byteLength(value) > MAX_PASSWORD_BYTES) {
          finish()
          reject(new Error('invalid_input'))
          return
        }
      }
    }
    stdin.on('data', onData)
  })
}

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) return promptHidden('Password: ')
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

/** This machine's UTC offset at a local wall time (noon by default), so DST is honoured. */
const offsetOn = (date: string, time = '12:00') =>
  -new Date(`${date}T${time}:00`).getTimezoneOffset()

/** The UTC offset of `zone` at the instant `ms`, in minutes. */
function zoneOffsetAt(zone: string, ms: number): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(ms))
    .find((part) => part.type === 'timeZoneName')?.value
  const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name ?? '')
  if (!match || match[1] === undefined) return 0
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
}

/** The UTC offset of `zone` at the local wall time `date` `time` (DST-aware). */
function zoneOffsetOn(zone: string, date: string, time: string): number {
  const wall = Date.parse(`${date}T${time}:00Z`)
  const first = zoneOffsetAt(zone, wall)
  return zoneOffsetAt(zone, wall - first * 60_000)
}

/** Why sign-in failed, in words safe to print (never the password). */
function loginFailure(error: unknown): string {
  if (error instanceof LoginError) {
    if (error.status === 401) return 'login: wrong login or password'
    if (error.status === 429) return 'login: too many attempts, try again later'
    return `login: the server refused (${error.status} ${error.code})`
  }
  if (error instanceof TypeError) return 'login: could not reach the server'
  return 'login'
}

/** Signs in with the password from the terminal or stdin and pulls the account's rows. */
async function connect(baseUrl: string, user: string): Promise<SyncEngine> {
  const password = await readPassword()
  let session: Awaited<ReturnType<typeof login>>
  try {
    session = await login({ baseUrl, fetch, login: user, password, device: 'gym-import' })
  } catch (error) {
    throw new StepError(loginFailure(error))
  }
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({ baseUrl, token: () => session.token, fetch }),
    now: () => Date.now(),
    random: () => randomBytes(10),
  })
  if (engine.bindUser(session.userId) !== 'ok') throw new StepError('pull')
  if ((await engine.sync()).outcome !== 'synced') throw new StepError('pull')
  return engine
}

type Planned = { name: TrainingMutationName; args: unknown }

/**
 * Groups planned mutations so each workout (its startWorkout and logSets) travels alone. Exercises
 * come first; everything else (weigh-ins) last.
 */
function pushGroups(mutations: readonly (ImportMutation | Planned)[]): Planned[][] {
  const exercises: Planned[] = []
  const workouts = new Map<string, Planned[]>()
  const rest: Planned[] = []
  for (const m of mutations) {
    const args = m.args as { id: string; workoutId?: string }
    const workoutId =
      m.name === 'startWorkout' ? args.id : m.name === 'logSet' ? args.workoutId : null
    if (m.name === 'createExercise') exercises.push(m)
    else if (workoutId) workouts.set(workoutId, [...(workouts.get(workoutId) ?? []), m])
    else rest.push(m)
  }
  return [exercises, ...workouts.values(), rest].filter((group) => group.length > 0)
}

/**
 * Sends planned mutations one group per sync and fails unless every one was accepted. A group of
 * at most MAX_PUSH_BATCH mutations is one push request, which the server applies in a single
 * transaction: a workout is written whole or not at all.
 */
async function push(engine: SyncEngine, mutations: readonly (ImportMutation | Planned)[]) {
  for (const group of pushGroups(mutations)) {
    if (group.length > MAX_PUSH_BATCH)
      console.log(`warning: a group of ${group.length} mutations is sent in parts`)
    for (const { name, args } of group) engine.mutate(name, args)
    const report = await engine.sync()
    if (
      report.outcome !== 'synced' ||
      report.quarantined.length > 0 ||
      engine.pending().length > 0
    ) {
      throw new StepError('sync')
    }
  }
}

const sha256 = (key: string) => createHash('sha256').update(key).digest()
const newId = () => uuidv7(Date.now(), randomBytes(10))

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
    const engine = await connect(opts.baseUrl, opts.user)
    const view = engine.view()
    const own = view.list('exercises') as { id: string; name: string }[]
    step = 'plan'
    const { preview, mutations } = planImport(parsed.sessions, {
      exercises: [...CATALOGUE, ...own],
      existing: assembleWorkouts(view.list('workouts'), view.list('sets')),
      hash: sha256,
      newId,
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
    await push(engine, mutations)
    console.log(`imported ${preview.new} workouts`)
  } catch (error) {
    throw error instanceof StepError ? error : new StepError(step)
  }
}

/** Markdown files under `dir`, sorted, skipping dot folders such as `.obsidian`. */
function markdownFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) out.push(path)
    }
  }
  walk(dir)
  return out.sort()
}

/** Reads a --map file into the planner's mapping; a bare string value is an exercise id. */
function readMap(file: string): ExerciseMapping {
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new StepError('map')
  const mapping: ExerciseMapping = {}
  for (const [name, value] of Object.entries(raw)) {
    const rule = (value ?? {}) as { exerciseId?: unknown; sameAs?: unknown }
    if (typeof value === 'string') mapping[name] = { exerciseId: value }
    else if (typeof rule.exerciseId === 'string') mapping[name] = { exerciseId: rule.exerciseId }
    else if (typeof rule.sameAs === 'string') mapping[name] = { sameAs: rule.sameAs }
    else throw new StepError('map')
  }
  return mapping
}

const where = (skip: { file: string; line?: number }) =>
  skip.line === undefined ? skip.file : `${skip.file}:${skip.line}`

async function importMarkdown(opts: {
  dir: string
  map: string | null
  apply: { baseUrl: string; user: string; allowSameDay: boolean } | null
}): Promise<void> {
  let step = 'read'
  try {
    const files = markdownFiles(opts.dir)
    const parsed: MarkdownImport = parseMarkdownNotes(
      files.map((path) => ({ file: relative(opts.dir, path), text: readFileSync(path, 'utf8') })),
    )
    step = 'map'
    const mapping = opts.map === null ? {} : readMap(opts.map)

    let engine: SyncEngine | null = null
    let own: { id: string; name: string; loadMeans?: string }[] = []
    let existing: ReturnType<typeof assembleWorkouts> = []
    let existingDays = new Set<string>()
    if (opts.apply !== null) {
      step = 'login'
      engine = await connect(opts.apply.baseUrl, opts.apply.user)
      const view = engine.view()
      own = view.list('exercises') as typeof own
      existing = assembleWorkouts(view.list('workouts'), view.list('sets'))
      existingDays = new Set(view.list('weigh_ins').map((row) => String(row.day)))
    }

    step = 'plan'
    const known = new Map<string, { name: string; loadMeans?: string }>(
      [...CATALOGUE, ...own].map((e) => [e.id, e]),
    )
    const unknownIds = Object.entries(mapping).filter(
      ([, rule]) => 'exerciseId' in rule && !known.has(rule.exerciseId),
    )
    // Each item's own zone at its own wall time; an item without a zone uses this machine's.
    const offsetMinutes = (date: string, time: string, item?: object) => {
      const zone = item && 'timezone' in item ? (item.timezone as string | null) : null
      return zone === null ? offsetOn(date, time) : zoneOffsetOn(zone, date, time)
    }

    // A session on a local date that already holds another workout may be the same training
    // logged in the app or by another import; it is skipped unless the owner allows it. Days are
    // read in the session's own zone, and workouts this import derives (an earlier, partly
    // failed run of the same notes) never count as another workout.
    const idOf = (session: (typeof parsed.sessions)[number]) =>
      importWorkoutId(
        session.sourceKey,
        Date.parse(`${session.date}T${session.startTime ?? '12:00'}:00Z`),
        sha256,
      )
    const derived = new Set(parsed.sessions.map(idOf))
    const others = existing.filter((workout) => !derived.has(workout.id))
    const sameDay: { file: string; date: string; ids: string[] }[] = []
    const stored = new Set(existing.map((workout) => workout.id))
    const sessions = parsed.sessions.filter((session) => {
      // Already imported: the planner counts it as a duplicate (or a conflict).
      if (stored.has(idOf(session))) return true
      const offset = offsetMinutes(session.date, session.startTime ?? '12:00', session)
      const clash = others
        .filter((workout) => localDayOf(workout.startedAt, offset) === session.date)
        .map((workout) => workout.id)
      if (clash.length === 0) return true
      sameDay.push({ file: session.file, date: session.date, ids: clash })
      return opts.apply?.allowSameDay === true
    })
    const { preview, mutations } = planImport(sessions, {
      exercises: [...CATALOGUE, ...own],
      existing,
      mapping,
      hash: sha256,
      newId,
      offsetMinutes,
    })
    const weighIns = planWeighIns(parsed.weighIns, { existingDays, newId, offsetMinutes })

    const sets = parsed.sessions.flatMap((s) => s.sets)
    const warmups = sets.filter((s) => s.kind === 'warmup').length
    console.log(
      `files ${files.length}, sessions ${parsed.sessions.length}, sets ${sets.length - warmups}, warm-ups ${warmups}, weigh-ins ${parsed.weighIns.length}`,
    )
    console.log(
      `sessions: new ${preview.new}, duplicate ${preview.duplicate}, conflict ${preview.conflict}; weigh-ins: new ${weighIns.new}, existing ${weighIns.existing}`,
    )
    for (const skip of parsed.skipped) {
      const exercise = skip.exercise === undefined ? '' : ` (${skip.exercise})`
      console.log(`skipped: ${where(skip)} ${skip.reason}${exercise}`)
    }
    for (const note of parsed.notes) {
      console.log(
        `note: ${where(note)} ${note.field} left blank: no single number (${note.exercise})`,
      )
    }
    for (const key of preview.conflicts) console.log(`conflict: ${key}`)
    for (const clash of sameDay) {
      const what = opts.apply?.allowSameDay ? 'imported anyway (--allow-same-day)' : 'skipped'
      console.log(
        `same-day: ${clash.file} ${clash.date} ${what}: the account already has workout ${clash.ids.join(', ')} that day`,
      )
    }
    for (const [name, rule] of unknownIds) {
      console.log(
        `map: unknown exercise id for ${name}: ${'exerciseId' in rule ? rule.exerciseId : ''}`,
      )
    }

    // What each source name says its load means, to flag a mapping that would read it wrongly.
    const nameKey = (name: string) => normalize(name).join(' ')
    const means = new Map<string, Set<string>>()
    for (const set of sets) {
      const key = nameKey(set.exercise)
      const seen = means.get(key) ?? new Set<string>()
      seen.add(set.loadMeans ?? 'unknown')
      means.set(key, seen)
    }
    for (const exercise of preview.exercises) {
      if (exercise.sameAs !== undefined) {
        console.log(`same as: ${exercise.source} -> ${exercise.sameAs}`)
      } else if (exercise.exerciseId !== null) {
        const target = known.get(exercise.exerciseId)
        console.log(`mapped: ${exercise.source} -> ${exercise.exerciseId}`)
        const said = means.get(nameKey(exercise.source)) ?? new Set()
        const records = target?.loadMeans ?? 'total'
        const differs = [...said].filter((m) => m !== 'unknown' && m !== records)
        if (differs.length > 0) {
          console.log(
            `  check: notes say ${differs.join('/')} load, ${exercise.exerciseId} records ${records}`,
          )
        }
      } else {
        const near = closeMatches(exercise.source, CATALOGUE, 3)
        const hint = near.length === 0 ? '' : ` (did you mean: ${near.map((e) => e.id).join(', ')})`
        console.log(`unmapped: ${exercise.source}${hint}`)
      }
    }

    if (opts.apply === null || engine === null) {
      console.log(
        'dry run; nothing was written. Add --apply --server <url> --login <name> to import',
      )
      console.log(
        'the dry run cannot see the account: duplicates, same-day workouts and existing weigh-ins are checked only with --apply',
      )
      return
    }
    if (unknownIds.length > 0) throw new StepError('map')
    const all = [...mutations, ...weighIns.mutations]
    if (all.length === 0) {
      console.log('nothing to import')
      return
    }
    step = 'write'
    await push(engine, all)
    console.log(`imported ${preview.new} workouts and ${weighIns.new} weigh-ins`)
  } catch (error) {
    throw error instanceof StepError ? error : new StepError(step)
  }
}

const MARKDOWN_USAGE =
  'Usage: node scripts/import-history.ts --markdown <dir> [--map <file.json>] [--apply --server <url> --login <name> [--allow-same-day]] (password prompted, or piped on stdin)'
const CSV_USAGE =
  'Usage: node scripts/import-history.ts <baseUrl> <login> <app> <file.csv> [--unit kg|lb] [--write] (password on stdin)'

/** `--name value` options and bare flags; null when an option lacks its value or is unknown. */
function readOptions(
  args: readonly string[],
  valued: readonly string[],
  bare: readonly string[],
): { values: Map<string, string>; flags: Set<string>; positional: string[] } | null {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (valued.includes(arg)) {
      const value = args[i + 1]
      if (value === undefined || value.startsWith('--') || values.has(arg)) return null
      values.set(arg, value)
      i++
    } else if (bare.includes(arg)) flags.add(arg)
    else if (arg.startsWith('--')) return null
    else positional.push(arg)
  }
  return { values, flags, positional }
}

async function main(args: readonly string[]): Promise<number> {
  if (args.includes('--markdown')) {
    const options = readOptions(
      args,
      ['--markdown', '--map', '--server', '--login'],
      ['--apply', '--allow-same-day'],
    )
    const dir = options?.values.get('--markdown')
    const server = options?.values.get('--server')
    const user = options?.values.get('--login')
    const apply = options?.flags.has('--apply') ?? false
    const remote = server !== undefined || user !== undefined
    if (!options || !dir || options.positional.length > 0 || apply !== remote) {
      console.error(MARKDOWN_USAGE)
      return 1
    }
    const allowSameDay = options.flags.has('--allow-same-day')
    if ((apply && (!server || !user)) || (allowSameDay && !apply)) {
      console.error(MARKDOWN_USAGE)
      return 1
    }
    await importMarkdown({
      dir,
      map: options.values.get('--map') ?? null,
      apply: apply ? { baseUrl: server as string, user: user as string, allowSameDay } : null,
    })
    return 0
  }

  const options = readOptions(args, ['--unit'], ['--write'])
  const unit = options?.values.get('--unit') ?? 'kg'
  const [baseUrl, user, app, file, ...extra] = options?.positional ?? []
  if (!options || !baseUrl || !user || !app || !file || extra.length > 0) {
    console.error(CSV_USAGE)
    return 1
  }
  if (unit !== 'kg' && unit !== 'lb') {
    console.error(CSV_USAGE)
    return 1
  }
  await importHistory({ baseUrl, user, app, file, unit, write: options.flags.has('--write') })
  return 0
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(`import failed: ${error instanceof StepError ? error.message : 'unknown'}`)
  process.exitCode = 1
}
