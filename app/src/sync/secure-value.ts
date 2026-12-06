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
): { get(): string | null; set(value: string | null): void } {
  let value: string | null = null
  let writes: Promise<void> = Promise.resolve()
  const persist = async () => {
    const target = value
    if (target === null) await keychain.deleteItemAsync(key)
    else await keychain.setItemAsync(key, target)
    if (value === target && pendingDelete.get()) pendingDelete.set(false)
  }
  const enqueue = () => {
    writes = writes.then(persist).catch(() => {}) // a failed write is retried by the next set
  }
  if (pendingDelete.get()) enqueue()
  else value = keychain.getItem(key)
  return {
    get: () => value,
    set(next) {
      value = next
      if (next === null) pendingDelete.set(true)
      enqueue()
    },
  }
}
