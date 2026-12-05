import { describe, expect, it } from 'vitest'
import { createViewVersion } from './view-version.ts'

function fakeHost() {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify: () => {
      for (const l of [...listeners]) l()
    },
  }
}

describe('view version', () => {
  it('counts host notifications from creation, before any component subscribes', () => {
    const host = fakeHost()
    const version = createViewVersion(host)
    expect(version.get()).toBe(0)
    host.notify() // a mutate between render and effect is not missed
    expect(version.get()).toBe(1)
  })

  it('tells subscribers and stops after unsubscribe', () => {
    const host = fakeHost()
    const version = createViewVersion(host)
    let calls = 0
    const off = version.subscribe(() => {
      calls += 1
    })
    host.notify()
    off()
    host.notify()
    expect(calls).toBe(1)
    expect(version.get()).toBe(2)
  })
})
