// Cardio in from Apple Health (step 5c): runs, rides and swims become cardio sessions, each once.
// Intensity comes from the wearable's own workout when one overlaps (asked for on demand), else
// from heart-rate samples in Health counted against the app's max heart rate, else the session
// is kept with no intensity data. Nothing here deletes: a session removed in Health stays until
// it is deleted in the app.
import {
  bestOverlap,
  type CardioSport,
  cardioSessionRow,
  healthCardioId,
  hrMaxOf,
  hrSummary,
  InvalidMutationError,
  isoAtOffset,
  localDate,
  observedMaxHr,
  type RowReader,
  sameActivity,
  settingsRow,
  type TrainingMutationName,
  TrainingStoreError,
  zoneSeconds,
} from '@gym-next/core'
import type { HealthCardioWorkout, HealthPort, HeartRateSample } from '../../native/health.ts'

const DAY_MS = 86_400_000
/** How far back a pass looks in Health: enough for the planner's 30-day longest run. */
export const CARDIO_WINDOW_DAYS = 42
/** A wearable scores a workout some time after it ends; keep asking for this long. */
const WHOOP_WAIT_DAYS = 3
/** The server's limit on one WHOOP request. */
const WHOOP_MAX_DAYS = 31
/** After WHOOP could not be asked (not connected, offline), wait this long before asking again. */
const WHOOP_RETRY_MS = 10 * 60_000
/** A workout "ending" later than this past now is not finished. */
const CLOCK_SLACK_MS = 5 * 60_000

const SPORT: Readonly<Record<HealthCardioWorkout['kind'], CardioSport>> = {
  run: 'run',
  ride: 'ride',
  swim: 'swim',
}

/** A scored WHOOP workout as GET /v1/whoop/workouts sends it. */
export interface WhoopWorkout {
  sport: string
  start: string
  end: string
  strain: number | null
  avgHr: number | null
  maxHr: number | null
  zoneS: number[] | null
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const whole = (value: unknown): number | null => {
  const n = num(value)
  return n === null ? null : Math.round(n)
}
/** Beats a minute a person can have; anything else (0 for "not recorded") is no value. */
const heartRate = (value: unknown): number | null => {
  const bpm = whole(value)
  return bpm !== null && bpm >= 20 && bpm <= 250 ? bpm : null
}

export function parseWhoopWorkouts(body: unknown): WhoopWorkout[] {
  const list = (body as { workouts?: unknown } | null)?.workouts
  return (Array.isArray(list) ? list : []).flatMap((value): WhoopWorkout[] => {
    const w = value as Record<string, unknown> | null
    if (typeof w?.start !== 'string' || typeof w.end !== 'string') return []
    if (!(Date.parse(w.end) > Date.parse(w.start))) return []
    const zones = Array.isArray(w.zoneS) ? w.zoneS.map(whole) : []
    return [
      {
        sport: typeof w.sport === 'string' ? w.sport : '',
        start: w.start,
        end: w.end,
        strain: num(w.strain),
        avgHr: heartRate(w.avgHr),
        maxHr: heartRate(w.maxHr),
        zoneS:
          zones.length === 6 && zones.every((s) => s !== null && s >= 0)
            ? (zones as number[])
            : null,
      },
    ]
  })
}

export interface CardioImportDeps {
  port: Pick<HealthPort, 'readCardio' | 'readHeartRate' | 'ownBundle'>
  sync: {
    view(): RowReader
    mutate(name: TrainingMutationName, args: unknown): unknown
  }
  /** Scored WHOOP workouts for UTC days from..to, or null when WHOOP cannot be asked now. */
  whoopWorkouts(from: string, to: string): Promise<WhoopWorkout[] | null>
  nowMs(): number
  offsetMinutes(): number
  /**
   * True only while the replica is known complete (see HealthEngineDeps). While it is being
   * refilled a session deleted here is not yet known, so nothing new is created.
   */
  replicaComplete(): boolean
}

export interface CardioImporter {
  /** One pass. `live` is asked after every wait; false stops before the next write. */
  run(live: () => boolean): Promise<void>
}

/** The store rejected the mutation itself (validation), as opposed to failing to store it. */
const refused = (error: unknown) =>
  error instanceof InvalidMutationError ||
  error instanceof TrainingStoreError ||
  (error instanceof Error && error.name === 'ZodError')

/** The samples of one source: the wearable's if it wrote any, else whichever wrote the most. */
function oneSource(samples: readonly HeartRateSample[]): { at: number; bpm: number }[] {
  const bySource = new Map<string, { at: number; bpm: number }[]>()
  for (const { at, bpm, sourceBundle } of samples) {
    const ms = at === null ? Number.NaN : Date.parse(at)
    if (!Number.isFinite(ms) || bpm === null || !(bpm > 0)) continue
    bySource.set(sourceBundle, [...(bySource.get(sourceBundle) ?? []), { at: ms, bpm }])
  }
  const ranked = [...bySource.entries()].sort(
    ([a, listA], [b, listB]) =>
      Number(b.toLowerCase().includes('whoop')) - Number(a.toLowerCase().includes('whoop')) ||
      listB.length - listA.length,
  )
  return ranked[0]?.[1] ?? []
}

export function createCardioImporter(deps: CardioImportDeps): CardioImporter {
  const { port, sync } = deps
  // Per launch: sessions whose heart-rate samples were read, and those WHOOP was asked about.
  const hrTried = new Set<string>()
  const whoopTried = new Set<string>()
  let whoopRetryAt = 0
  const zonesTried = new Set<string>()

  const write = (name: TrainingMutationName, args: unknown) => {
    try {
      sync.mutate(name, args)
    } catch (error) {
      // A session the store refuses is skipped; any other failure (storage) ends the pass.
      if (!refused(error)) throw error
    }
  }

  function create(workout: HealthCardioWorkout): void {
    const start = workout.startedAt === null ? Number.NaN : Date.parse(workout.startedAt)
    const end = workout.endedAt === null ? Number.NaN : Date.parse(workout.endedAt)
    if (!(end > start) || end > deps.nowMs() + CLOCK_SLACK_MS) return
    if (workout.sourceBundle === port.ownBundle()) return
    const distanceM =
      workout.distanceM !== null && workout.distanceM >= 1 ? Math.round(workout.distanceM) : null
    let id: string
    try {
      id = healthCardioId(workout.id, start)
    } catch {
      return
    }
    // Known already, live or deleted here: never created again.
    if (sync.view().readArchived('cardio_sessions', id) !== undefined) return
    // The same activity written to Health by a second device (a watch and a strap) is one
    // session: the one already here stays, and takes a distance it lacks.
    const sport = SPORT[workout.kind]
    const twin = liveSessions().find(
      ({ row, ...window }) => row.sport === sport && sameActivity(window, { start, end }),
    )
    if (twin !== undefined) {
      if (twin.row.source === 'health' && twin.row.distanceM === null && distanceM !== null)
        write('updateCardioSession', { id: twin.row.id, patch: { distanceM } })
      return
    }
    const elapsedS = Math.floor((end - start) / 1000)
    const moving = workout.durationS === null ? elapsedS : Math.round(workout.durationS)
    const offset = deps.offsetMinutes()
    write('logCardioSession', {
      id,
      source: 'health',
      externalId: workout.id.toLowerCase(),
      sport,
      startedAt: isoAtOffset(start, offset),
      endedAt: isoAtOffset(end, offset),
      durationS: Math.min(Math.max(moving, 1), Math.max(elapsedS, 1)),
      distanceM,
    })
  }

  /** Live sessions inside the window, oldest first. */
  function liveSessions() {
    const since = deps.nowMs() - CARDIO_WINDOW_DAYS * DAY_MS
    return sync
      .view()
      .list('cardio_sessions')
      .flatMap((raw) => {
        const parsed = cardioSessionRow.safeParse(raw)
        if (!parsed.success) return []
        const start = Date.parse(parsed.data.startedAt)
        const end = Date.parse(parsed.data.endedAt)
        return start >= since ? [{ row: parsed.data, start, end }] : []
      })
      .sort((a, b) => a.start - b.start)
  }
  /** Those that came from Health: the only ones this import adds intensity to. */
  const sessions = () => liveSessions().filter(({ row }) => row.source === 'health')

  async function attachWhoop(live: () => boolean): Promise<void> {
    const waiting = deps.nowMs() - WHOOP_WAIT_DAYS * DAY_MS
    const earliest = deps.nowMs() - (WHOOP_MAX_DAYS - 1) * DAY_MS
    const wanted = sessions().filter(
      ({ row, end }) =>
        row.intensitySource !== 'whoop' &&
        end >= earliest &&
        (end >= waiting || !whoopTried.has(row.id)),
    )
    if (wanted.length === 0 || deps.nowMs() < whoopRetryAt) return
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    // Kept inside the server's 31-day limit: the server itself reads a day either side.
    const from = day(Math.max(earliest, Math.min(...wanted.map(({ start }) => start))))
    const to = day(Math.min(deps.nowMs(), Math.max(...wanted.map(({ end }) => end))))
    const workouts = await deps.whoopWorkouts(from, to)
    if (!live()) return
    if (workouts === null) {
      whoopRetryAt = deps.nowMs() + WHOOP_RETRY_MS
      return
    }
    for (const { row } of wanted) whoopTried.add(row.id)
    const windows = workouts.map((w) => ({ start: Date.parse(w.start), end: Date.parse(w.end) }))
    for (const { row, start, end } of wanted) {
      const match = bestOverlap({ start, end }, windows)
      const workout = match === null ? undefined : workouts[match]
      if (workout === undefined) continue
      if (workout.avgHr === null && workout.zoneS === null && workout.strain === null) continue
      write('updateCardioSession', {
        id: row.id,
        patch: {
          avgHr: workout.avgHr,
          maxHr: workout.maxHr,
          zoneS: workout.zoneS,
          strain: workout.strain,
          intensitySource: 'whoop',
        },
      })
    }
  }

  async function countFromHeartRate(live: () => boolean): Promise<void> {
    const settings = settingsRow.safeParse(sync.view().list('settings')[0])
    const today = localDate(deps.nowMs(), deps.offsetMinutes())
    const observed = observedMaxHr(
      sync
        .view()
        .list('cardio_sessions')
        .flatMap((raw) => {
          const parsed = cardioSessionRow.safeParse(raw)
          return parsed.success ? [parsed.data] : []
        }),
      today,
      deps.offsetMinutes(),
    )
    const hrMax = settings.success ? hrMaxOf(settings.data.profile, today, observed) : null
    // A wearable can write its samples to Health hours after the session: a recent session
    // with none yet is read again on every pass, an older one once per launch.
    const waiting = deps.nowMs() - WHOOP_WAIT_DAYS * DAY_MS
    for (const { row, start, end } of sessions()) {
      // Counted earlier without a max heart rate, and there is one now: count the zones.
      const zonesOwed = row.intensitySource === 'health-hr' && row.zoneS === null && hrMax !== null
      if (zonesOwed ? zonesTried.has(row.id) : row.intensitySource !== null) continue
      if (!zonesOwed && hrTried.has(row.id) && end < waiting) continue
      if (zonesOwed) zonesTried.add(row.id)
      const samples = await port.readHeartRate({
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      })
      if (!live()) return
      hrTried.add(row.id)
      const beats = oneSource(samples)
      const summary = hrSummary(beats, { start, end })
      if (summary === null) continue
      write('updateCardioSession', {
        id: row.id,
        patch: {
          ...summary,
          // Without a max heart rate the heart rates are kept and zones are not guessed.
          zoneS: hrMax === null ? null : zoneSeconds(beats, hrMax.bpm, { start, end }),
          intensitySource: 'health-hr',
        },
      })
    }
  }

  return {
    async run(live) {
      const since = new Date(deps.nowMs() - CARDIO_WINDOW_DAYS * DAY_MS).toISOString()
      const workouts = await port.readCardio({ since })
      if (!live()) return
      // A copy with a distance first, so it is the one kept when two devices wrote the same run.
      const ordered = [...workouts].sort(
        (a, b) => Number(b.distanceM !== null) - Number(a.distanceM !== null),
      )
      if (deps.replicaComplete()) for (const workout of ordered) create(workout)
      await attachWhoop(live)
      if (!live()) return
      await countFromHeartRate(live)
    },
  }
}
