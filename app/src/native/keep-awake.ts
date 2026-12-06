// Keep the screen awake only while a session is open. The platform calls are injected
// (expo-keep-awake.ts adapts expo-keep-awake), repeated requests are ignored, and a failure never
// throws, so the screen-sleep policy can never break logging.

export interface KeepAwakePlatform {
  activate(): Promise<void>
  deactivate(): Promise<void>
}

export interface KeepAwake {
  /** True while a session is open. */
  set(on: boolean): void
}

export function createKeepAwake(platform: KeepAwakePlatform): KeepAwake {
  let current = false
  const run = (call: () => Promise<void>) => {
    try {
      call().catch(() => {})
    } catch {
      // Unavailable: the phone just sleeps as usual.
    }
  }
  return {
    set(on) {
      if (on === current) return
      current = on
      run(on ? platform.activate : platform.deactivate)
    },
  }
}
