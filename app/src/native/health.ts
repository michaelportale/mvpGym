// Apple Health behind a port (B2). The sync rules (features/health/) talk only to this interface.
// The real adapter is expo-health.ts (@kingstinct/react-native-healthkit); where HealthKit is not
// available it is null and Settings shows Health as unavailable. createFakeHealth is the stand-in
// the tests drive.
import type { Load } from '@gym-next/core'

export type HealthAccessState = 'on' | 'off' | 'unknown'

/**
 * Write access per type, as HealthKit reports it. Read access is not here: HealthKit never tells
 * an app whether reading was allowed (a denial just looks like no data).
 */
export interface HealthWriteAccess {
  workouts: HealthAccessState
  bodyMass: HealthAccessState
}

/** Apple's sync identifier prefix for everything this app writes. */
export const SYNC_ID_PREFIX = 'mvpgym-'

/** A finished workout as Health receives it (traditional strength training; no energy). */
export interface HealthWorkoutSave {
  syncId: string
  /** Apple's sync version metadata: ms at which the phone planned this export. */
  version: number
  start: string
  end: string
  volumeKg: number
  partial: boolean
}

/** A manual weigh-in as body mass, marked user-entered, at the time it was typed. */
export interface HealthBodyMassSave {
  syncId: string
  version: number
  at: string
  load: Load
}

/** One body-mass sample from an anchored query. Fields can be missing on malformed samples. */
export interface BodyMassSample {
  id: string
  startedAt: string | null
  kg: number | null
  /** The bundle identifier of the app or device that wrote it. */
  sourceBundle: string
  /** Apple's sync identifier metadata, if the writer set one. */
  syncId: string | null
}

export interface BodyMassPage {
  samples: BodyMassSample[]
  /** Sample ids deleted since the anchor. */
  deleted: string[]
  anchor: string
}

export type HealthCardioKind = 'run' | 'ride' | 'swim'

/** A finished running, cycling or swimming workout in Health. Fields can be missing. */
export interface HealthCardioWorkout {
  /** The workout's UUID in Health. */
  id: string
  kind: HealthCardioKind
  startedAt: string | null
  endedAt: string | null
  /** Moving time in seconds, as Health reports it. */
  durationS: number | null
  distanceM: number | null
  sourceBundle: string
}

export interface HeartRateSample {
  at: string | null
  bpm: number | null
  sourceBundle: string
}

/** The stored anchor could not be decoded; read again without one. */
export class HealthAnchorError extends Error {
  constructor() {
    super('malformed Health anchor')
    this.name = 'HealthAnchorError'
  }
}

export interface HealthPort {
  /**
   * Asks for write workout + body mass and read body mass, workouts and heart rate. Rejects when
   * the request fails. Asking again only shows the sheet for types not asked before.
   */
  requestAccess(): Promise<void>
  /** Write access per type as HealthKit reports it (read denial is not detectable). */
  writeAccess(): Promise<HealthWriteAccess>
  /** Saves with sync id and version metadata; Health keeps one object per sync id. */
  saveWorkout(workout: HealthWorkoutSave): Promise<void>
  saveBodyMass(sample: HealthBodyMassSave): Promise<void>
  /** Deletes this app's objects with the sync id. */
  deleteBySyncId(syncId: string): Promise<void>
  /** Deletes every workout and body-mass object from this app's source with an mvpgym- sync id. */
  deleteAllOwn(): Promise<void>
  /** Anchored body-mass query from the start of `sinceDay` (local). Rejects HealthAnchorError. */
  readBodyMass(options: { anchor: string | null; sinceDay: string }): Promise<BodyMassPage>
  /**
   * Running, cycling and swimming workouts that started at or after `since` (ISO), from every
   * source, oldest first. A read that was not allowed looks like none.
   */
  readCardio(options: { since: string }): Promise<HealthCardioWorkout[]>
  /** Heart-rate samples between `start` and `end` (ISO), from every source, oldest first. */
  readHeartRate(options: { start: string; end: string }): Promise<HeartRateSample[]>
  /** This app's bundle identifier, as Health records it as a source. */
  ownBundle(): string
}

export interface StoredObject {
  kind: 'workout' | 'bodyMass'
  version: number
  data: HealthWorkoutSave | HealthBodyMassSave
}

export interface FakeHealth extends HealthPort {
  /** Every adapter call in order, e.g. "saveWorkout mvpgym-w-1@100". */
  calls: string[]
  /** This app's objects in Health by sync id. A save at or below the stored version is ignored. */
  objects: Map<string, StoredObject>
  /** Body-mass samples ever added, oldest first (append with addSample). */
  samples: BodyMassSample[]
  addSample(sample: BodyMassSample): void
  /** Deletes a sample in Health; the next anchored query reports it once. */
  deleteSample(id: string): void
  /** What writeAccess answers, or rejects with. */
  access: HealthWriteAccess | Error
  /** Methods that reject. */
  failing: Set<string>
  /** While set, every save waits for it. */
  gate: Promise<void> | null
  /** The next readBodyMass with an anchor rejects HealthAnchorError. */
  badAnchor: boolean
  /** Every readBodyMass request. */
  reads: { anchor: string | null; sinceDay: string }[]
  /** Cardio workouts in Health, and every readCardio request's `since`. */
  cardio: HealthCardioWorkout[]
  cardioReads: string[]
  /** Heart-rate samples in Health, and every readHeartRate request as "start..end". */
  heartRates: HeartRateSample[]
  heartRateReads: string[]
}

export const FAKE_BUNDLE = 'com.mvpgym.app'

export function createFakeHealth(): FakeHealth {
  const gone = new Set<string>()
  let deletedSince: string[] = []
  const fake: FakeHealth = {
    calls: [],
    objects: new Map(),
    samples: [],
    addSample(sample) {
      fake.samples.push(sample)
    },
    deleteSample(id) {
      gone.add(id)
      deletedSince.push(id)
    },
    access: { workouts: 'on', bodyMass: 'on' },
    failing: new Set(),
    gate: null,
    badAnchor: false,
    reads: [],
    cardio: [],
    cardioReads: [],
    heartRates: [],
    heartRateReads: [],
    async requestAccess() {
      fake.calls.push('requestAccess')
      if (fake.failing.has('requestAccess')) throw new Error('Health is not available')
    },
    async writeAccess() {
      fake.calls.push('writeAccess')
      if (fake.access instanceof Error) throw fake.access
      return fake.access
    },
    async saveWorkout(workout) {
      fake.calls.push(`saveWorkout ${workout.syncId}@${workout.version}`)
      await save('workout', workout)
    },
    async saveBodyMass(sample) {
      fake.calls.push(`saveBodyMass ${sample.syncId}@${sample.version}`)
      await save('bodyMass', sample)
    },
    async deleteBySyncId(syncId) {
      fake.calls.push(`deleteBySyncId ${syncId}`)
      if (fake.failing.has('deleteBySyncId')) throw new Error('Health delete failed')
      fake.objects.delete(syncId)
    },
    async deleteAllOwn() {
      fake.calls.push('deleteAllOwn')
      if (fake.failing.has('deleteAllOwn')) throw new Error('Health delete failed')
      for (const key of [...fake.objects.keys()])
        if (key.startsWith(SYNC_ID_PREFIX)) fake.objects.delete(key)
    },
    async readBodyMass({ anchor, sinceDay }) {
      fake.calls.push('readBodyMass')
      fake.reads.push({ anchor, sinceDay })
      if (fake.failing.has('readBodyMass')) throw new Error('Health read failed')
      if (anchor !== null && fake.badAnchor) {
        fake.badAnchor = false
        throw new HealthAnchorError()
      }
      const from = anchor === null ? 0 : Number(anchor.slice('anchor-'.length))
      const fresh = fake.samples
        .slice(from)
        .filter(
          (s) => !gone.has(s.id) && (s.startedAt === null || s.startedAt.slice(0, 10) >= sinceDay),
        )
      const deleted = anchor === null ? [] : deletedSince
      deletedSince = []
      return { samples: fresh, deleted, anchor: `anchor-${fake.samples.length}` }
    },
    async readCardio({ since }) {
      fake.calls.push('readCardio')
      fake.cardioReads.push(since)
      if (fake.failing.has('readCardio')) throw new Error('Health read failed')
      return fake.cardio.filter((w) => w.startedAt === null || w.startedAt >= since)
    },
    async readHeartRate({ start, end }) {
      fake.calls.push('readHeartRate')
      fake.heartRateReads.push(`${start}..${end}`)
      if (fake.failing.has('readHeartRate')) throw new Error('Health read failed')
      return fake.heartRates.filter((s) => s.at === null || (s.at >= start && s.at <= end))
    },
    ownBundle: () => FAKE_BUNDLE,
  }

  async function save(kind: StoredObject['kind'], data: HealthWorkoutSave | HealthBodyMassSave) {
    if (fake.gate !== null) await fake.gate
    if (fake.failing.has(kind === 'workout' ? 'saveWorkout' : 'saveBodyMass'))
      throw new Error('Health save failed')
    const stored = fake.objects.get(data.syncId)
    if (stored !== undefined && stored.version >= data.version) return
    fake.objects.set(data.syncId, { kind, version: data.version, data })
  }

  return fake
}
