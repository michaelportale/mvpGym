// Shared by the Today models: the time context they read and the estimate wording.

export interface HomeCtx {
  /** Now, ISO with the device offset. */
  nowIso: string
  /** The device's local date. */
  today: string
}

/** "About 55 min" for a whole number of seconds. */
export function minutesText(seconds: number): string {
  return `About ${Math.max(1, Math.round(seconds / 60))} min`
}
