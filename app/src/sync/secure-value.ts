/** The expo-secure-store calls one keychain value uses. */
export interface Keychain {
  getItem(key: string): string | null
  setItemAsync(key: string, value: string): Promise<void>
  deleteItemAsync(key: string): Promise<void>
}

/** A non-secret flag kept outside the keychain: a delete was asked for and not yet confirmed. */
export interface PendingDelete {
  get(): boolean
  set(on: boolean): void
}

export interface SecureValue {
  get(): string | null
  set(value: string | null): void
  /**
   * Resolves once the writes asked for so far have settled: whether the keychain holds the
   * latest value. `get` answers from memory at once, so it cannot tell a value that will be
   * there at the next launch from one whose write failed.
   */
  saved(): Promise<boolean>
}

/**
 * One keychain value. Reads are served from memory so a sign-out takes effect at once. Keychain
 * writes run one after another and each stores the latest value, so a sign-out's delete can
 * never land after, and wipe, the session of a sign-in that followed it. A sign-out records a
 * pending delete before the keychain call; until a write confirms the keychain holds the latest
 * value, a launch reads the value as gone and deletes it again, so a failed delete never signs
 * the user back in.
 */
export function createSecureValue(
  key: string,
  keychain: Keychain,
  pendingDelete: PendingDelete,
): SecureValue {
  let value: string | null = null
  /** What the keychain is known to hold; undefined while a write has failed or not yet run. */
  let stored: string | null | undefined
  let writes: Promise<void> = Promise.resolve()
  const persist = async () => {
    const target = value
    stored = undefined
    if (target === null) await keychain.deleteItemAsync(key)
    else await keychain.setItemAsync(key, target)
    stored = target
    if (value === target && pendingDelete.get()) pendingDelete.set(false)
  }
  const enqueue = () => {
    writes = writes.then(persist).catch(() => {}) // a failed write is retried by the next set
  }
  if (pendingDelete.get()) enqueue()
  else {
    value = keychain.getItem(key)
    stored = value
  }
  return {
    get: () => value,
    set(next) {
      value = next
      if (next === null) pendingDelete.set(true)
      enqueue()
    },
    saved: () => writes.then(() => stored === value),
  }
}
