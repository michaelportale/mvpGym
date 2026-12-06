import { isoAtOffset } from '@gym-next/core'

/**
 * "Now" as an ISO timestamp with the device's current UTC offset (S2: never `Z`), read on every
 * call so a time-zone change applies to the next write.
 */
export function clockAt(nowMs: () => number, offsetMinutes: () => number): () => string {
  return () => isoAtOffset(nowMs(), offsetMinutes())
}

/** The device clock. `getTimezoneOffset` is minutes behind UTC, so its sign is flipped. */
export const deviceNow = clockAt(Date.now, () => -new Date().getTimezoneOffset())
