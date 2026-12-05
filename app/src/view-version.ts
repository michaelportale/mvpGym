/**
 * A counter bumped on every host notification, subscribed from creation so a notification between
 * a component's render and its subscription is never missed. useView reads it through
 * useSyncExternalStore; the engine's cached view can be the same object across mutations, so the
 * view itself can't serve as the snapshot.
 */
export interface ViewVersion {
  get(): number
  subscribe(listener: () => void): () => void
}

export function createViewVersion(host: {
  subscribe(listener: () => void): () => void
}): ViewVersion {
  let version = 0
  const listeners = new Set<() => void>()
  host.subscribe(() => {
    version += 1
    for (const listener of [...listeners]) listener()
  })
  return {
    get: () => version,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
