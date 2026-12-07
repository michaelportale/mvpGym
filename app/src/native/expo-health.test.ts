import { beforeEach, describe, expect, it, vi } from 'vitest'

// The native module cannot load under Vitest; these tests cover only how the adapter reads its
// answers. The replacement is hoisted above the import of expo-health.ts.
const kit = vi.hoisted(() => ({
  isHealthDataAvailable: vi.fn(() => true),
  currentAppSource: vi.fn(() => ({ bundleIdentifier: 'app.test', name: 'Test' })),
  saveQuantitySample: vi.fn(),
  saveWorkoutSample: vi.fn(),
}))
vi.mock('@kingstinct/react-native-healthkit', () => ({
  default: kit,
  AuthorizationStatus: { notDetermined: 0, sharingDenied: 1, sharingAuthorized: 2 },
  ComparisonPredicateOperator: { equalTo: 4 },
  WorkoutActivityType: { traditionalStrengthTraining: 50 },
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
