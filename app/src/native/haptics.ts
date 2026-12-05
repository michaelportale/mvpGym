// The app's only haptics (F5): exactly three events, one system pattern each. Nothing else buzzes.
// The platform call is injected (expo-haptics.ts adapts expo-haptics), and a failure never throws,
// so a haptic can never block or undo a write.

export type HapticEvent = 'saved' | 'rest-ended' | 'write-failed'
export type HapticPattern = 'success' | 'warning' | 'error'

export const HAPTIC_PATTERNS: Readonly<Record<HapticEvent, HapticPattern>> = {
  saved: 'success',
  'rest-ended': 'warning',
  'write-failed': 'error',
}

export interface Haptics {
  play(event: HapticEvent): void
}

export function createHaptics(playPattern: (pattern: HapticPattern) => Promise<void>): Haptics {
  return {
    play(event) {
      try {
        playPattern(HAPTIC_PATTERNS[event]).catch(() => {})
      } catch {
        // System haptics off or unavailable: the app stays fully usable.
      }
    },
  }
}
