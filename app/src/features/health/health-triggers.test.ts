import { describe, expect, it } from 'vitest'
import { FOREGROUND_SYNC_MS } from '../../sync/engine-host.ts'
import { HEALTH_SETTLE_MS, startHealthTriggers } from './health-triggers.ts'

function setup(run: () => Promise<void> = async () => {}) {
  const listeners = new Set<() => void>()
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let next = 0
  let runs = 0
  const clock = { now: 1_000_000 }
  const triggers = startHealthTriggers({
    run: () => {
      runs++
      return run()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setTimer(fn, ms) {
      timers.set(++next, { fn, ms })
      return next
    },
    clearTimer: (handle) => timers.delete(handle as number),
    now: () => clock.now,
  })
  return {
    triggers,
    change: () => {
      for (const l of listeners) l()
    },
    fire() {
      const pending = [...timers.values()]
      timers.clear()
      for (const t of pending) t.fn()
    },
    timers,
    listeners,
    clock,
    runs: () => runs,
  }
}

describe('startHealthTriggers', () => {
  it('runs one pass after a burst of changes settles', () => {
    const t = setup()
    t.change()
    t.change()
    t.change()
    expect(t.runs()).toBe(0)
    expect([...t.timers.values()].map((x) => x.ms)).toEqual([HEALTH_SETTLE_MS])
    t.fire()
    expect(t.runs()).toBe(1)
  })

  it('runs at once on foreground and drops a waiting timer', () => {
    const t = setup()
    t.change()
    t.triggers.foreground()
    expect(t.runs()).toBe(1)
    expect(t.timers.size).toBe(0)
  })

  it('throttles foreground passes like the sync does', () => {
    const t = setup()
    t.triggers.foreground()
    t.clock.now += FOREGROUND_SYNC_MS - 1
    t.triggers.foreground()
    expect(t.runs()).toBe(1)
    t.clock.now += 1
    t.triggers.foreground()
    expect(t.runs()).toBe(2)
  })

  it('swallows a failing pass', async () => {
    const t = setup(() => Promise.reject(new Error('boom')))
    t.triggers.foreground()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.runs()).toBe(1)
  })

  it('stops listening and clears its timer', () => {
    const t = setup()
    t.change()
    t.triggers.stop()
    expect(t.listeners.size).toBe(0)
    expect(t.timers.size).toBe(0)
  })
})
