import { beforeEach, describe, expect, it, vi } from 'vitest'

// The native module cannot load under Vitest; these tests cover only how the adapter reads its
// answers. The replacement is hoisted above the import of expo-health.ts.
const kit = vi.hoisted(() => ({
  isHealthDataAvailable: vi.fn(() => true),
  currentAppSource: vi.fn(() => ({ bundleIdentifier: 'app.test', name: 'Test' })),
  saveQuantitySample: vi.fn(),
  saveWorkoutSample: vi.fn(),
  requestAuthorization: vi.fn(async () => true),
  queryWorkoutSamples: vi.fn(),
  queryQuantitySamples: vi.fn(),
}))
vi.mock('@kingstinct/react-native-healthkit', () => ({
  default: kit,
  AuthorizationStatus: { notDetermined: 0, sharingDenied: 1, sharingAuthorized: 2 },
  ComparisonPredicateOperator: { equalTo: 4 },
  WorkoutActivityType: { traditionalStrengthTraining: 50, cycling: 13, running: 37, swimming: 46 },
}))

const { createExpoHealth } = await import('./expo-health.ts')

const workout = {
  syncId: 'mvpgym-w-1',
  version: 1,
  start: '2026-12-05T10:00:00.000Z',
  end: '2026-12-05T11:00:00.000Z',
  volumeKg: 1000,
  partial: false,
}
const weight = {
  syncId: 'mvpgym-bw-2026-12-05',
  version: 1,
  at: '2026-12-05T07:00:00.000Z',
  load: { value: 80.5, unit: 'kg' as const },
}

describe('expo health adapter saves', () => {
  beforeEach(() => {
    kit.saveQuantitySample.mockReset()
    kit.saveWorkoutSample.mockReset()
  })

  it('a body-mass save that resolves without a sample is a failure', async () => {
    kit.saveQuantitySample.mockResolvedValue(undefined)
    await expect(createExpoHealth()?.saveBodyMass(weight)).rejects.toThrow(/not saved/)
  })

  it('a workout save that resolves without a workout is a failure', async () => {
    kit.saveWorkoutSample.mockResolvedValue(undefined)
    await expect(createExpoHealth()?.saveWorkout(workout)).rejects.toThrow(/not saved/)
  })

  it('saves that return the saved object succeed', async () => {
    kit.saveQuantitySample.mockResolvedValue({ uuid: 'q' })
    kit.saveWorkoutSample.mockResolvedValue({ uuid: 'w' })
    const health = createExpoHealth()
    await expect(health?.saveBodyMass(weight)).resolves.toBeUndefined()
    await expect(health?.saveWorkout(workout)).resolves.toBeUndefined()
  })
})

describe('expo health adapter cardio reads', () => {
  const source = (bundleIdentifier: string) => ({ source: { bundleIdentifier, name: 'x' } })

  it('asks to read workouts and heart rate as well as body mass', async () => {
    await createExpoHealth()?.requestAccess()
    expect(kit.requestAuthorization).toHaveBeenCalledWith({
      toShare: ['HKWorkoutTypeIdentifier', 'HKQuantityTypeIdentifierBodyMass'],
      toRead: [
        'HKQuantityTypeIdentifierBodyMass',
        'HKWorkoutTypeIdentifier',
        'HKQuantityTypeIdentifierHeartRate',
      ],
    })
  })

  it('reads runs, rides and swims with metres and seconds, and nothing else', async () => {
    const start = new Date('2026-12-04T07:00:00.000Z')
    const end = new Date('2026-12-04T07:40:00.000Z')
    kit.queryWorkoutSamples.mockResolvedValue([
      {
        uuid: 'AAAA',
        workoutActivityType: 37,
        startDate: start,
        endDate: end,
        duration: { quantity: 2380.4, unit: 's' },
        totalDistance: { quantity: 8012.4, unit: 'meters' },
        sourceRevision: source('com.garmin.connect.mobile'),
      },
      // Strength training (this app's own exports included) is not cardio.
      { uuid: 'BBBB', workoutActivityType: 50, startDate: start, endDate: end },
      // A swim with no distance and a unit this adapter does not know.
      {
        uuid: 'CCCC',
        workoutActivityType: 46,
        startDate: start,
        endDate: 'broken',
        duration: { quantity: 30, unit: 'min' },
        totalDistance: { quantity: 1, unit: 'furlongs' },
      },
    ])
    const since = '2026-10-24T18:00:00.000Z'
    expect(await createExpoHealth()?.readCardio({ since })).toEqual([
      {
        id: 'AAAA',
        kind: 'run',
        startedAt: '2026-12-04T07:00:00.000Z',
        endedAt: '2026-12-04T07:40:00.000Z',
        durationS: 2380.4,
        distanceM: 8012.4,
        sourceBundle: 'com.garmin.connect.mobile',
      },
      {
        id: 'CCCC',
        kind: 'swim',
        startedAt: '2026-12-04T07:00:00.000Z',
        endedAt: null,
        durationS: null,
        distanceM: null,
        sourceBundle: '',
      },
    ])
    expect(kit.queryWorkoutSamples).toHaveBeenCalledWith({
      limit: 0,
      ascending: true,
      filter: { date: { startDate: new Date(since) } },
    })
  })

  it('reads heart rate in beats a minute inside the window', async () => {
    const at = new Date('2026-12-04T07:01:00.000Z')
    kit.queryQuantitySamples.mockResolvedValue([
      { quantity: 151, startDate: at, sourceRevision: source('com.whoop.iphone') },
      { quantity: Number.NaN, startDate: 'broken' },
    ])
    const window = { start: '2026-12-04T07:00:00.000Z', end: '2026-12-04T07:40:00.000Z' }
    expect(await createExpoHealth()?.readHeartRate(window)).toEqual([
      { at: '2026-12-04T07:01:00.000Z', bpm: 151, sourceBundle: 'com.whoop.iphone' },
      { at: null, bpm: null, sourceBundle: '' },
    ])
    expect(kit.queryQuantitySamples).toHaveBeenCalledWith('HKQuantityTypeIdentifierHeartRate', {
      limit: 0,
      ascending: true,
      unit: 'count/min',
      filter: { date: { startDate: new Date(window.start), endDate: new Date(window.end) } },
    })
  })
})
