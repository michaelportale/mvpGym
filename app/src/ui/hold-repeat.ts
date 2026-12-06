// S16 hold to repeat on a stepper: one step on press, repeats after a delay at a steady rate, and
// stops on release (or sliding off) without an extra step. Timers are injected for tests.
import { timing } from '../theme/tokens.ts'

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface HoldRepeat {
  pressIn(step: () => void): void
  pressOut(): void
}

export function createHoldRepeat(
  timers: Timers,
  delayMs: number = timing.holdRepeatDelay,
  intervalMs: number = timing.holdRepeatInterval,
): HoldRepeat {
  let handle: unknown = null
  const stop = () => {
    if (handle !== null) timers.clearTimeout(handle)
    handle = null
  }
  return {
    pressIn(step) {
      stop()
      step()
      const repeat = (wait: number) => {
        handle = timers.setTimeout(() => {
          step()
          repeat(intervalMs)
        }, wait)
      }
      repeat(delayMs)
    },
    pressOut: stop,
  }
}
