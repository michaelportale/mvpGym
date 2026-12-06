// VoiceOver announcements for state changes the user did not directly see (F4.2). The platform
// call is injected (app-context passes AccessibilityInfo.announceForAccessibility), so this stays
// testable and a platform without a screen-reader bridge never throws.

export interface Announcer {
  /** Speak a state change: set saved, rest over, item moved, move refused. */
  say(text: string): void
  /** Speak a failure once; repeats stay quiet until a later success clears it. */
  failure(text: string): void
  /** Speak a success and clear the remembered failure. */
  success(text: string): void
}

export function createAnnouncer(speak: (text: string) => void): Announcer {
  let lastFailure: string | null = null
  const say = (text: string) => {
    try {
      speak(text)
    } catch {
      // Announcements are feedback only; they never block or undo anything.
    }
  }
  return {
    say,
    failure(text) {
      if (lastFailure === text) return
      lastFailure = text
      say(text)
    },
    success(text) {
      lastFailure = null
      say(text)
    },
  }
}
