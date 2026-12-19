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
   * Saves `next` in the keychain without making it the value `get` answers with. True once the
   * keychain holds it and nothing recorded on this phone would remove it at the next launch;
   * the caller then publishes it with `set(next)`, which has nothing left to write. False when
   * that could not be confirmed, or when a `set` or another `prepare` was asked for after this
   * one (even while it was still waiting its turn, in which case nothing is written at all):
   * `get` answers as before, and the keychain follows the later request.
   */
  prepare(next: string): Promise<boolean>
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
  /**
   * What the keychain is known to hold with no pending delete left to remove it at the next
   * launch; undefined while a write is out, has failed, or its pending delete is not cleared.
   */
  let stored: string | null | undefined
  let writes: Promise<void> = Promise.resolve()
  /**
   * Counts every `set` and `prepare` asked for. A prepare is only good while it is the latest
   * request: one made stale by a later request must not reach the keychain, or a sign-out
   * would be undone and a launch could find a token nobody published.
   */
  let requests = 0
  const write = (target: string | null) => {
    stored = undefined
    return target === null ? keychain.deleteItemAsync(key) : keychain.setItemAsync(key, target)
  }
  /** The keychain holds `target`. It counts as stored only once no pending delete remains. */
  const confirm = (target: string | null) => {
    if (pendingDelete.get()) pendingDelete.set(false)
    stored = target
  }
  const persist = async () => {
    const target = value
    await write(target)
    // A set made meanwhile has queued its own write, which decides.
    if (value === target) confirm(target)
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
      requests += 1
      // Prepared and confirmed already: publishing it is this assignment and nothing else.
      if (next !== null && stored === next) return
      try {
        if (next === null) pendingDelete.set(true)
      } finally {
        enqueue() // the keychain delete is still tried when recording it failed
      }
    },
    prepare(next) {
      // Taken now, not when the queue reaches this write: a request made while it waits counts.
      requests += 1
      const mine = requests
      const done = writes.then(async () => {
        if (requests !== mine) return false // stale before it started: nothing is written
        try {
          await write(next)
          // A request made meanwhile has queued its own write, which decides.
          if (requests !== mine) return false
          confirm(next)
          return true
        } catch {
          // The keychain may hold `next` all the same. Put it back to the value in use; when
          // that is "nothing", record the delete first so a launch repeats it if it fails.
          try {
            if (value === null) pendingDelete.set(true)
          } catch {
            // The record could not be written; the delete below is still tried.
          }
          enqueue()
          return false
        }
      })
      writes = done.then(() => {})
      return done
    },
  }
}
