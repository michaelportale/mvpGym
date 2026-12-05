// Spoken text for VoiceOver, built in one place so it can be tested and never drifts (F4.1).
// Labels read as words: no symbols, dashes or unit shorthand.
import type { Load, LoadMeans } from '@gym-next/core'

export const NOT_SET = 'not set'

const UNIT_WORDS = {
  kg: ['kilogram', 'kilograms'],
  lb: ['pound', 'pounds'],
} as const

/** "75 pounds", "30 pounds each" for a per-hand load, "weight not set" when empty. */
export function loadWords(load: Load | null, loadMeans: LoadMeans | null): string {
  if (load === null) return `weight ${NOT_SET}`
  const [one, many] = UNIT_WORDS[load.unit]
  const words = `${load.value} ${load.value === 1 ? one : many}`
  return loadMeans === 'each' ? `${words} each` : words
}

/** "8 reps", "1 rep", "reps not set". */
export function repsWords(reps: number | null): string {
  if (reps === null) return `reps ${NOT_SET}`
  return `${reps} ${reps === 1 ? 'rep' : 'reps'}`
}

export type SetRowState = 'done' | 'active' | 'pending'

const STATE_WORDS: Record<SetRowState, string> = {
  done: 'done',
  active: 'current',
  pending: 'to do',
}

export interface SetRowLabelInput {
  /** 1-based position shown to the user. */
  index: number
  load: Load | null
  loadMeans: LoadMeans | null
  reps: number | null
  state: SetRowState
  /** Last time's values, read as part of the same stop. */
  previous?: { load: Load | null; loadMeans: LoadMeans | null; reps: number | null } | null
}

/** One VoiceOver stop per set row: "Set 2, 75 pounds each, 8 reps, done". */
export function setRowLabel(row: SetRowLabelInput): string {
  const parts = [
    `Set ${row.index}`,
    loadWords(row.load, row.loadMeans),
    repsWords(row.reps),
    STATE_WORDS[row.state],
  ]
  if (row.previous)
    parts.push(
      `previous ${loadWords(row.previous.load, row.previous.loadMeans)}`,
      repsWords(row.previous.reps),
    )
  return parts.join(', ')
}

export type MoveDirection = 'up' | 'down'

/** A reorder control names what it moves: "Move Squat up". */
export function moveLabel(name: string, direction: MoveDirection): string {
  return `Move ${name} ${direction}`
}

/** Announced after a move: "Bench press moved to position 2" (1-based). */
export function movedAnnouncement(name: string, position: number): string {
  return `${name} moved to position ${position}`
}

/** Announced when a move is refused at the edge of the list. */
export function moveRefusedAnnouncement(name: string, direction: MoveDirection): string {
  return `${name} is already ${direction === 'up' ? 'first' : 'last'}`
}
