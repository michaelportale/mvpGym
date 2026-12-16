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

  it('saved tells whether the keychain really holds the latest value, once its writes have settled', async () => {
    const items = new Map<string, string>()
    let failing = false
    const keychain: Keychain = {
      getItem: (key) => items.get(key) ?? null,
      async setItemAsync(key, value) {
        if (failing) throw new Error('keychain unavailable')
        items.set(key, value)
      },
      async deleteItemAsync(key) {
        items.delete(key)
      },
    }
    const value = createSecureValue(KEY, keychain, flag())
    expect(await value.saved()).toBe(true) // nothing asked for, nothing to save
    value.set('first')
    expect(await value.saved()).toBe(true)
    expect(items.get(KEY)).toBe('first')
    failing = true
    value.set('second')
    expect(value.get()).toBe('second') // in memory at once, as before
    expect(await value.saved()).toBe(false)
    expect(items.get(KEY)).toBe('first')
    // The next write stores the latest value, and saved says so.
    failing = false
    value.set('third')
    expect(await value.saved()).toBe(true)
    expect(items.get(KEY)).toBe('third')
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
