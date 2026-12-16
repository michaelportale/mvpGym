import { describe, expect, it } from 'vitest'
import { createSecureValue, type Keychain } from './secure-value.ts'

const KEY = 'session_token'
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** An in-memory keychain whose next `failures` deletes reject. */
function fakeKeychain(start: string | null) {
  const items = new Map<string, string>()
  if (start !== null) items.set(KEY, start)
  let failures = 0
  const keychain: Keychain = {
    getItem: (key) => items.get(key) ?? null,
    async setItemAsync(key, value) {
      items.set(key, value)
    },
    async deleteItemAsync(key) {
      if (failures > 0) {
        failures -= 1
        throw new Error('keychain unavailable')
      }
      items.delete(key)
    },
  }
  return { keychain, items, failNextDeletes: (n: number) => (failures = n) }
}

function flag() {
  let on = false
  return { get: () => on, set: (next: boolean) => (on = next) }
}

describe('secure value (the keychain session token)', () => {
  it('reads the stored value at launch and writes the latest value through', async () => {
    const { keychain, items } = fakeKeychain('old')
    const value = createSecureValue(KEY, keychain, flag())
    expect(value.get()).toBe('old')
    value.set('new')
    expect(value.get()).toBe('new')
    await settle()
    expect(items.get(KEY)).toBe('new')
  })

  /** A keychain that counts its writes, can refuse them, and can hold one until released. */
  function slowKeychain(start: string | null) {
    const items = new Map<string, string>()
    if (start !== null) items.set(KEY, start)
    const control = { failing: false, writes: 0, hold: null as Promise<void> | null }
    const keychain: Keychain = {
      getItem: (key) => items.get(key) ?? null,
      async setItemAsync(key, value) {
        control.writes += 1
        await control.hold
        if (control.failing) throw new Error('keychain unavailable')
        items.set(key, value)
      },
      async deleteItemAsync(key) {
        control.writes += 1
        if (control.failing) throw new Error('keychain unavailable')
        items.delete(key)
      },
    }
    return { keychain, items, control }
  }

  it('prepare saves a value without handing it out; set then publishes it with nothing left to write', async () => {
    const { keychain, items, control } = slowKeychain(null)
    const pending = flag()
    const value = createSecureValue(KEY, keychain, pending)
    let release = () => {}
    control.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const prepared = value.prepare('fresh')
    await settle()
    expect(value.get()).toBeNull() // not readable while the keychain write is still out
    release()
    expect(await prepared).toBe(true)
    expect(items.get(KEY)).toBe('fresh')
    expect(value.get()).toBeNull() // and not until the caller publishes it
    value.set('fresh')
    expect(value.get()).toBe('fresh')
    await settle()
    expect(control.writes).toBe(1)
    expect(createSecureValue(KEY, keychain, pending).get()).toBe('fresh')
  })

  it('prepare answers false when the keychain refuses, and the value in use is untouched', async () => {
    const { keychain, items, control } = slowKeychain('current')
    const value = createSecureValue(KEY, keychain, flag())
    control.failing = true
    expect(await value.prepare('fresh')).toBe(false)
    expect(value.get()).toBe('current')
    control.failing = false
    await settle()
    expect(items.get(KEY)).toBe('current')
    expect(await value.prepare('fresh')).toBe(true)
  })

  it('prepare is not done while an earlier delete is still pending and that record cannot be cleared', async () => {
    // A sign-out's delete was recorded and never confirmed. The next launch wipes whatever the
    // keychain holds for as long as that record stands, so a value saved under it is not saved.
    const { keychain, items } = slowKeychain('old')
    let on = true
    let refusing = true
    const pending = {
      get: () => on,
      set: (next: boolean) => {
        if (refusing) throw new Error('database is locked')
        on = next
      },
    }
    const value = createSecureValue(KEY, keychain, pending)
    expect(await value.prepare('fresh')).toBe(false)
    expect(value.get()).toBeNull()
    await settle()
    const relaunched = createSecureValue(KEY, keychain, pending)
    expect(relaunched.get()).toBeNull() // what the caller was told is what a launch finds
    // Once the record can be cleared, a prepared value is there at the next launch.
    refusing = false
    expect(await relaunched.prepare('fresh')).toBe(true)
    expect(on).toBe(false)
    relaunched.set('fresh')
    await settle()
    expect(items.get(KEY)).toBe('fresh')
    expect(createSecureValue(KEY, keychain, pending).get()).toBe('fresh')
  })

  it('a prepare overtaken by a sign-out answers false, and the sign-out stands', async () => {
    const { keychain, items, control } = slowKeychain('current')
    const pending = flag()
    const value = createSecureValue(KEY, keychain, pending)
    let release = () => {}
    control.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const prepared = value.prepare('fresh')
    await settle()
    value.set(null)
    release()
    expect(await prepared).toBe(false)
    await settle()
    expect(value.get()).toBeNull()
    expect(items.has(KEY)).toBe(false)
    expect(pending.get()).toBe(false)
    expect(createSecureValue(KEY, keychain, pending).get()).toBeNull()
  })

  it('a sign-out still deletes from the keychain when its pending record cannot be written', async () => {
    const { keychain, items } = slowKeychain('token')
    const pending = {
      get: () => false,
      set: () => {
        throw new Error('database is locked')
      },
    }
    const value = createSecureValue(KEY, keychain, pending)
    expect(() => value.set(null)).toThrow('database is locked')
    expect(value.get()).toBeNull()
    await settle()
    expect(items.has(KEY)).toBe(false)
  })

  it('a sign-out whose keychain delete fails stays signed out at the next launch', async () => {
    const { keychain, items, failNextDeletes } = fakeKeychain('token')
    const pending = flag()
    const first = createSecureValue(KEY, keychain, pending)
    failNextDeletes(1)
    first.set(null)
    expect(first.get()).toBeNull()
    await settle()
    expect(items.get(KEY)).toBe('token') // the delete failed
    expect(pending.get()).toBe(true)

    const relaunched = createSecureValue(KEY, keychain, pending)
    expect(relaunched.get()).toBeNull()
    await settle()
    expect(items.has(KEY)).toBe(false)
    expect(pending.get()).toBe(false)
  })

  it('a delete that keeps failing still reads as signed out on every launch', async () => {
    const { keychain, failNextDeletes } = fakeKeychain('token')
    const pending = flag()
    failNextDeletes(3)
    createSecureValue(KEY, keychain, pending).set(null)
    await settle()
    expect(createSecureValue(KEY, keychain, pending).get()).toBeNull()
    await settle()
    expect(createSecureValue(KEY, keychain, pending).get()).toBeNull()
  })

  it('a sign-in right after a sign-out keeps the new session, in order', async () => {
    const { keychain, items } = fakeKeychain('old')
    const pending = flag()
    const value = createSecureValue(KEY, keychain, pending)
    value.set(null)
    value.set('fresh')
    await settle()
    expect(items.get(KEY)).toBe('fresh')
    expect(pending.get()).toBe(false)
    expect(createSecureValue(KEY, keychain, pending).get()).toBe('fresh')
  })

  it('a sign-in after a failed sign-out delete clears the pending delete once it is stored', async () => {
    const { keychain, items, failNextDeletes } = fakeKeychain('old')
    const pending = flag()
    const value = createSecureValue(KEY, keychain, pending)
    failNextDeletes(1)
    value.set(null)
    await settle()
    expect(pending.get()).toBe(true)
    value.set('fresh')
    await settle()
    expect(items.get(KEY)).toBe('fresh')
    expect(pending.get()).toBe(false)
  })
})
