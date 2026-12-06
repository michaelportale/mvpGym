import { describe, expect, it } from 'vitest'
import { createViewVersion, gateVersion } from './view-version.ts'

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

  it('a hidden screen holds its version and is not told of changes until it shows again', () => {
    const host = fakeHost()
    const version = createViewVersion(host)
    let calls = 0
    const hidden = gateVersion(version, false)
    const off = hidden.subscribe(() => {
      calls += 1
    })
    host.notify()
    host.notify()
    expect(calls).toBe(0)
    const held = hidden.get()
    host.notify()
    expect(hidden.get()).toBe(held)
    off()
    // Shown again: it reads the current version, so it renders once with the latest view.
    const shown = gateVersion(version, true)
    expect(shown.get()).toBe(3)
    expect(shown.get()).not.toBe(hidden.get())
    shown.subscribe(() => {
      calls += 1
    })
    host.notify()
    expect(calls).toBe(1)
  })
})
