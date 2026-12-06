import { describe, expect, it } from 'vitest'
import { createHoldRepeat } from './hold-repeat.ts'

/** A hand-driven clock: timers fire only when time is advanced. */
function fakeTimers() {
  let now = 0
  let next = 1
  const pending = new Map<number, { at: number; fn: () => void }>()
  return {
    setTimeout: (fn: () => void, ms: number) => {
      const id = next++
      pending.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout: (id: unknown) => void pending.delete(id as number),
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (due === undefined) break
        pending.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
  }
}

describe('hold to repeat (S16)', () => {
  it('hold repeats after 400 ms at about 8 per second and the release adds nothing', () => {
    const timers = fakeTimers()
    const hold = createHoldRepeat(timers)
    let steps = 0
    hold.pressIn(() => steps++)
    expect(steps).toBe(1)
    timers.advance(399)
    expect(steps).toBe(1)
    timers.advance(1)
    expect(steps).toBe(2)
    timers.advance(1000)
    expect(steps).toBe(10)
    hold.pressOut()
    timers.advance(1000)
    expect(steps).toBe(10)
  })

  it('a quick tap steps once, and a new press cancels the old repeat', () => {
    const timers = fakeTimers()
    const hold = createHoldRepeat(timers)
    let a = 0
    let b = 0
    hold.pressIn(() => a++)
    hold.pressOut()
    timers.advance(2000)
    expect(a).toBe(1)
    hold.pressIn(() => a++)
    hold.pressIn(() => b++)
    timers.advance(400)
    expect([a, b]).toEqual([2, 2])
    hold.pressOut()
  })
})
