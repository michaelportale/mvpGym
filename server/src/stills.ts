// Exercise stills (D9): the two free-exercise-db frames per catalogue exercise, fetched and
// SHA-256 checked by scripts/fetch-stills.ts into a data directory, never committed, and served to
// signed-in clients by GET /v1/exercise-images/:id/:n.
import { dirname, join } from 'node:path'
import { exerciseById } from '@gym-next/core'

/** `EXERCISE_STILLS_DIR`, else `exercise-stills/` beside the database (`DATABASE_PATH`). */
export function stillsDirFrom(env: Readonly<Record<string, string | undefined>>): string {
  if (env.EXERCISE_STILLS_DIR) return env.EXERCISE_STILLS_DIR
  return join(dirname(env.DATABASE_PATH ?? './data/app.db'), 'exercise-stills')
}

/**
 * The file for frame `frame` of a catalogue exercise, or null when the exercise or frame is not in
 * the catalogue. Paths come only from the catalogue's own image list, never from the request.
 */
export function stillFile(dir: string, exerciseId: string, frame: string): string | null {
  if (!/^\d$/.test(frame)) return null
  const exercise = exerciseById(exerciseId)
  if (exercise === undefined || exercise.source !== 'catalogue') return null
  const image = exercise.images[Number(frame)]
  return image === undefined ? null : join(dir, image)
}
