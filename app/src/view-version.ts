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

const HIDDEN = -1

/**
 * The version as a screen sees it. A hidden screen (a visited tab, or an entry under the top of
 * its stack) is never told of changes and holds one snapshot, so it does not re-render or
 * recompute its models on every logged set; shown again, it reads the current version and
 * renders once with the latest view.
 */
export function gateVersion(version: ViewVersion, onScreen: boolean): ViewVersion {
  if (onScreen) return version
  return { get: () => HIDDEN, subscribe: () => () => {} }
}
