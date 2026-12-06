// Exercise stills on the phone (D9): one cache file per catalogue frame, fetched once from the
// authenticated server route and then read offline. Files sit behind the native StillFiles port.
import type { StillFiles } from '../../native/stills.ts'

const EXERCISE_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_FRAME = 9

function validFrame(exerciseId: string, frame: number): boolean {
  return EXERCISE_ID.test(exerciseId) && Number.isInteger(frame) && frame >= 0 && frame <= MAX_FRAME
}

/** The cache file name for one frame ("Squat-0.jpg"), or null for an id that is not a catalogue id. */
export function stillFileName(exerciseId: string, frame: number): string | null {
  return validFrame(exerciseId, frame) ? `${exerciseId}-${frame}.jpg` : null
}

/** The server route for one frame. */
export function stillUrl(baseUrl: string, exerciseId: string, frame: number): string {
  return `${baseUrl.replace(/\/+$/, '')}/v1/exercise-images/${exerciseId}/${frame}`
}

export interface Stills {
  /** The local URI of a frame: cached, else downloaded now. Null when it cannot be had. */
  uri(exerciseId: string, frame: number): Promise<string | null>
}

/** A failure never throws and caches nothing, so the next view tries again. */
export function createStills(
  files: StillFiles,
  deps: {
    /** Read per request, so a server change applies at once. */
    baseUrl: () => string
    /** The token for this exact request address (the session-tokens choke point). */
    token: (url: string) => string | null
  },
): Stills {
  const inFlight = new Map<string, Promise<string | null>>()
  return {
    async uri(exerciseId, frame) {
      const name = stillFileName(exerciseId, frame)
      if (name === null) return null
      try {
        const cached = files.find(name)
        if (cached !== null) return cached
      } catch {
        return null
      }
      const pending = inFlight.get(name)
      if (pending !== undefined) return pending
      const url = stillUrl(deps.baseUrl(), exerciseId, frame)
      const token = deps.token(url)
      if (token === null) return null
      const download = files
        .download(url, name, {
          authorization: `Bearer ${token}`,
        })
        .catch(() => null)
        .finally(() => inFlight.delete(name))
      inFlight.set(name, download)
      return download
    },
  }
}
