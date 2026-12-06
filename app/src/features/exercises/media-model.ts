// The exercise media block (plan-and-exercises §5.3): the two stills alternate about once a second,
// muted. Under Reduce Motion frame 0 shows still and a tap toggles. It takes no space until both
// frames load; a failure removes it without a spinner or dialog. Custom exercises have no media.
import type { Exercise } from '@gym-next/core'
import type { Stills } from './stills-model.ts'

export interface MediaState {
  /** Frames this exercise has (0 for customs and entries without stills). */
  frames: number
  uris: readonly string[] | null
  failed: boolean
  frame: number
  /** True while the frames alternate on their own (loaded, and Reduce Motion off). */
  animating: boolean
  reduceMotion: boolean
}

export type MediaAction =
  | { type: 'loaded'; uris: readonly string[] }
  | { type: 'failed' }
  | { type: 'tick' }
  | { type: 'tap' }
  | { type: 'motion'; reduce: boolean }

/** Frame indexes to load: none for custom exercises. */
export function mediaFrames(exercise: Pick<Exercise, 'source' | 'images'>): number[] {
  return exercise.source === 'catalogue' ? exercise.images.map((_, i) => i) : []
}

export function mediaInit(
  exercise: Pick<Exercise, 'source' | 'images'>,
  reduceMotion: boolean,
): MediaState {
  return {
    frames: mediaFrames(exercise).length,
    uris: null,
    failed: false,
    frame: 0,
    animating: false,
    reduceMotion,
  }
}

const next = (state: MediaState) => (state.frame + 1) % Math.max(1, state.frames)

export function mediaReduce(state: MediaState, action: MediaAction): MediaState {
  switch (action.type) {
    case 'loaded':
      return {
        ...state,
        uris: action.uris,
        failed: false,
        frame: 0,
        animating: !state.reduceMotion && action.uris.length > 1,
      }
    case 'failed':
      return { ...state, failed: true, animating: false }
    case 'tick':
      return state.animating ? { ...state, frame: next(state) } : state
    case 'tap':
      return mediaVisible(state) && state.reduceMotion ? { ...state, frame: next(state) } : state
    case 'motion':
      return {
        ...state,
        reduceMotion: action.reduce,
        frame: action.reduce ? 0 : state.frame,
        animating: !action.reduce && mediaVisible(state) && (state.uris?.length ?? 0) > 1,
      }
  }
}

/** Shown only once every frame has loaded. */
export function mediaVisible(state: MediaState): boolean {
  return state.frames > 0 && !state.failed && state.uris !== null && state.uris.length > 0
}

/** Every frame's local URI, or null when any frame cannot be had. */
export async function loadMedia(
  stills: Stills,
  exercise: Pick<Exercise, 'id' | 'source' | 'images'>,
): Promise<string[] | null> {
  const frames = mediaFrames(exercise)
  if (frames.length === 0) return null
  try {
    const uris = await Promise.all(frames.map((frame) => stills.uri(exercise.id, frame)))
    return uris.every((uri): uri is string => uri !== null) ? uris : null
  } catch {
    return null
  }
}
