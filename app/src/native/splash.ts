// The launch splash stays up until the app's first frame is on screen, and never longer: a boot
// that throws, or a first render that never commits, still lets it go. The platform calls are
// injected (expo-splash.ts adapts expo-splash-screen) and a failure never throws.

export interface SplashPlatform {
  preventAutoHide(): Promise<unknown>
  hide(): Promise<unknown>
}

export interface Splash {
  /** Hides the splash. Only the first call does anything. */
  release(): void
}

/** The longest the splash may stay up, whatever happens during boot. */
export const SPLASH_FAILSAFE_MS = 10_000

function safely(call: () => Promise<unknown>): void {
  try {
    call().catch(() => {})
  } catch {
    // Unavailable: the splash goes when the native side decides.
  }
}

/** Keeps the splash up from now until `release`, or until the failsafe fires. */
export function holdSplash(
  platform: SplashPlatform,
  setTimer: (fn: () => void, ms: number) => unknown,
): Splash {
  let released = false
  const splash: Splash = {
    release() {
      if (released) return
      released = true
      safely(platform.hide)
    },
  }
  safely(platform.preventAutoHide)
  setTimer(splash.release, SPLASH_FAILSAFE_MS)
  return splash
}

/** Runs the boot step; if it throws, the splash goes before the error surfaces. */
export function bootBehindSplash<T>(splash: Splash, boot: () => T): T {
  try {
    return boot()
  } catch (error) {
    splash.release()
    throw error
  }
}
