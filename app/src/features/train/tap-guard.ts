/**
 * Swallows a repeat press inside `windowMs` of the last accepted one, so a bounce on the one-tap
 * Done button (which moves on to the next set after a log) never logs a second set.
 */
export function createTapGuard(windowMs: number): { accept(nowMs: number): boolean } {
  let last: number | null = null
  return {
    accept(nowMs) {
      if (last !== null && nowMs >= last && nowMs - last < windowMs) return false
      last = nowMs
      return true
    },
  }
}
