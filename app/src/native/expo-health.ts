// Native adapter for health.ts over @kingstinct/react-native-healthkit. The sync rules live in
// features/health and are tested against createFakeHealth; expo-health.test.ts covers only how
// this adapter reads the library's answers.
//
// A re-save at the same sync id and version is idempotent: HealthKit replaces the object and
// raises no error (checked on the iOS 26.5 simulator: one live object afterwards), so there is
// no duplicate error to catch here.
import HealthKit, {
  AuthorizationStatus,
  ComparisonPredicateOperator,
  type FilterForSamples,
  type QuantitySample,
  WorkoutActivityType,
} from '@kingstinct/react-native-healthkit'
import {
  type BodyMassPage,
  type BodyMassSample,
  type HealthAccessState,
  HealthAnchorError,
  type HealthCardioKind,
  type HealthCardioWorkout,
  type HealthPort,
  type HealthWriteAccess,
  SYNC_ID_PREFIX,
} from './health.ts'

const WORKOUT = 'HKWorkoutTypeIdentifier'
const BODY_MASS = 'HKQuantityTypeIdentifierBodyMass'
const HEART_RATE = 'HKQuantityTypeIdentifierHeartRate'
// Apple's own keys, so Health keeps one object per sync id and replaces it on a higher version.
const SYNC_ID = 'HKMetadataKeySyncIdentifier'
const SYNC_VERSION = 'HKMetadataKeySyncVersion'
const USER_ENTERED = 'HKWasUserEntered'
const VOLUME_KG = 'MvpGymVolumeKg'
const VOLUME_PARTIAL = 'MvpGymVolumePartial'

/** The bridge's messages for an anchor it cannot decode (core/ios/Anchors.swift). */
const BAD_ANCHOR = /Invalid base64 string|Error recreating/

/** The real adapter, or null where HealthKit is not available (iPad without Health, Android). */
export function createExpoHealth(): HealthPort | null {
  let available = false
  try {
    available = HealthKit.isHealthDataAvailable()
  } catch {
    available = false
  }
  if (!available) return null

  /** Only this app's objects with the given sync-id predicate. */
  const own = (metadata: FilterForSamples['metadata']): FilterForSamples => ({
    sources: [HealthKit.currentAppSource()],
    metadata,
  })

  return {
    async requestAccess() {
      const ok = await HealthKit.requestAuthorization({
        toShare: [WORKOUT, BODY_MASS],
        toRead: [BODY_MASS, WORKOUT, HEART_RATE],
      })
      if (!ok) throw new Error('Apple Health access could not be requested')
    },

    async writeAccess(): Promise<HealthWriteAccess> {
      return {
        workouts: accessOf(HealthKit.authorizationStatusFor(WORKOUT)),
        bodyMass: accessOf(HealthKit.authorizationStatusFor(BODY_MASS)),
      }
    },

    async saveWorkout(workout) {
      const saved = await HealthKit.saveWorkoutSample(
        WorkoutActivityType.traditionalStrengthTraining,
        [],
        new Date(workout.start),
        new Date(workout.end),
        undefined,
        {
          [SYNC_ID]: workout.syncId,
          [SYNC_VERSION]: workout.version,
          [VOLUME_KG]: workout.volumeKg,
          [VOLUME_PARTIAL]: workout.partial,
        },
      )
      if (!saved) throw new Error('Apple Health: workout not saved')
    },

    async saveBodyMass(sample) {
      const at = new Date(sample.at)
      // The bridge resolves undefined when HealthKit reports no error but did not save.
      const saved = await HealthKit.saveQuantitySample(
        BODY_MASS,
        sample.load.unit,
        sample.load.value,
        at,
        at,
        { [SYNC_ID]: sample.syncId, [SYNC_VERSION]: sample.version, [USER_ENTERED]: true },
      )
      if (!saved) throw new Error('Apple Health: weigh-in not saved')
    },

    async deleteBySyncId(syncId) {
      const type = syncId.startsWith(`${SYNC_ID_PREFIX}w-`) ? WORKOUT : BODY_MASS
      await HealthKit.deleteObjects(
        type,
        own({
          withMetadataKey: SYNC_ID,
          operatorType: ComparisonPredicateOperator.equalTo,
          value: syncId,
        }),
      )
    },

    async deleteAllOwn() {
      // Every object this app writes has an mvpgym- sync id, so "own source with a sync id" is
      // the same set. Not BEGINSWITH: HealthKit raises on it in a delete predicate and the app
      // terminates (seen on the iOS 26.5 simulator).
      const filter = own({ withMetadataKey: SYNC_ID })
      await HealthKit.deleteObjects(WORKOUT, filter)
      await HealthKit.deleteObjects(BODY_MASS, filter)
    },

    async readBodyMass({ anchor, sinceDay }): Promise<BodyMassPage> {
      try {
        const page = await HealthKit.queryQuantitySamplesWithAnchor(BODY_MASS, {
          limit: 0,
          unit: 'kg',
          ...(anchor === null ? {} : { anchor }),
          filter: { date: { startDate: localMidnight(sinceDay) } },
        })
        return {
          samples: page.samples.map(toSample),
          deleted: page.deletedSamples.map((d) => d.uuid),
          anchor: page.newAnchor,
        }
      } catch (error) {
        if (anchor !== null && error instanceof Error && BAD_ANCHOR.test(error.message))
          throw new HealthAnchorError()
        throw error
      }
    },

    async readCardio({ since }) {
      // The activity types are picked here, not in the query: a predicate HealthKit dislikes
      // raises and terminates the app (see deleteAllOwn).
      const workouts = await HealthKit.queryWorkoutSamples({
        limit: 0,
        ascending: true,
        filter: { date: { startDate: new Date(since) } },
      })
      return workouts.flatMap((workout): HealthCardioWorkout[] => {
        const kind = CARDIO_KINDS.get(workout.workoutActivityType)
        if (kind === undefined) return []
        const distance = workout.totalDistance
        return [
          {
            id: workout.uuid,
            kind,
            startedAt: isoOf(workout.startDate),
            endedAt: isoOf(workout.endDate),
            durationS: workout.duration?.unit === 's' ? finite(workout.duration.quantity) : null,
            // The bridge reports total distance in metres, under either spelling.
            distanceM:
              distance?.unit === 'meters' || distance?.unit === 'm'
                ? finite(distance.quantity)
                : null,
            sourceBundle: workout.sourceRevision?.source?.bundleIdentifier ?? '',
          },
        ]
      })
    },

    async readHeartRate({ start, end }) {
      const samples = await HealthKit.queryQuantitySamples(HEART_RATE, {
        limit: 0,
        ascending: true,
        unit: 'count/min',
        filter: { date: { startDate: new Date(start), endDate: new Date(end) } },
      })
      return samples.map((sample) => ({
        at: isoOf(sample.startDate),
        bpm: finite(sample.quantity),
        sourceBundle: sample.sourceRevision?.source?.bundleIdentifier ?? '',
      }))
    },

    ownBundle: () => HealthKit.currentAppSource().bundleIdentifier,
  }
}

const CARDIO_KINDS: ReadonlyMap<WorkoutActivityType, HealthCardioKind> = new Map([
  [WorkoutActivityType.running, 'run'],
  [WorkoutActivityType.cycling, 'ride'],
  [WorkoutActivityType.swimming, 'swim'],
])

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const isoOf = (date: unknown): string | null =>
  date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null

function accessOf(status: AuthorizationStatus): HealthAccessState {
  if (status === AuthorizationStatus.sharingAuthorized) return 'on'
  if (status === AuthorizationStatus.sharingDenied) return 'off'
  return 'unknown'
}

/** The start of a local day "YYYY-MM-DD" on this phone. */
function localMidnight(day: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

function toSample(sample: QuantitySample): BodyMassSample {
  const started = sample.startDate instanceof Date ? sample.startDate.getTime() : Number.NaN
  const syncId = (sample.metadata as Record<string, unknown> | undefined)?.[SYNC_ID]
  return {
    id: sample.uuid,
    startedAt: Number.isFinite(started) ? new Date(started).toISOString() : null,
    kg: Number.isFinite(sample.quantity) ? sample.quantity : null,
    sourceBundle: sample.sourceRevision?.source?.bundleIdentifier ?? '',
    syncId: typeof syncId === 'string' ? syncId : null,
  }
}
