import type { LoadKind } from './exercise.ts'
import { cleanNumber } from './increments.ts'
import { isDone, type Load, type SetLog } from './workout.ts'

/** Moves a load by whole steps (±1 for the stepper, ±1 or ±2 for chips), never below 0. */
export function stepLoad(value: number | null, step: number, steps: number): number {
  if (!Number.isFinite(step) || step <= 0) {
    throw new RangeError(`step must be a finite number > 0, got ${step}`)
  }
  return Math.max(0, cleanNumber((value ?? 0) + steps * step))
}

export function stepReps(value: number | null, delta: number): number {
  return Math.max(0, Math.round((value ?? 0) + delta))
}

export type KeypadKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '.'
  | 'backspace'

export interface KeypadState {
  text: string
  /** True until the first key: that key replaces the shown value. */
  fresh: boolean
}

const MAX_CHARS = 6

export function openKeypad(value: number | null): KeypadState {
  return { text: value === null ? '' : String(value), fresh: true }
}

export function pressKey(state: KeypadState, key: KeypadKey, mode: 'load' | 'reps'): KeypadState {
  const text = state.fresh ? '' : state.text
  if (key === 'backspace') return { text: text.slice(0, -1), fresh: false }
  if (key === '.') {
    if (mode === 'reps' || text.includes('.')) return { text, fresh: false }
    const next = text === '' ? '0.' : `${text}.`
    return { text: next.length > MAX_CHARS ? text : next, fresh: false }
  }
  const next = text === '0' ? key : `${text}${key}`
  return { text: next.length > MAX_CHARS ? text : next, fresh: false }
}

export function keypadValue(state: KeypadState): number | null {
  if (state.text === '') return null
  const value = Number.parseFloat(state.text)
  return Number.isFinite(value) ? value : null
}

/** What Complete still waits for: a load (unless not externally loaded), then reps. */
export function completeBlocker(
  set: { load: Load | null; reps: number | null },
  exercise: { loadKind: LoadKind },
): 'load' | 'reps' | null {
  if (set.load === null && exercise.loadKind === 'external') return 'load'
  if (set.reps === null) return 'reps'
  return null
}

function sameLoad(a: Load | null, b: Load | null): boolean {
  if (a === null || b === null) return a === b
  return a.unit === b.unit && a.value === b.value
}

/**
 * Patches carrying a changed load to later undone sets of the same exercise and kind that still
 * hold the previous (inherited) load. `changed` carries the new load.
 */
export function carryForwardPatches(
  sets: readonly SetLog[],
  changed: SetLog,
  previousLoad: Load | null,
): { id: string; load: Load | null }[] {
  if (sameLoad(changed.load, previousLoad)) return []
  const index = sets.findIndex((set) => set.id === changed.id)
  if (index === -1) return []
  const patches: { id: string; load: Load | null }[] = []
  for (const set of sets.slice(index + 1)) {
    if (set.exerciseId !== changed.exerciseId || set.kind !== changed.kind || isDone(set)) continue
    if (sameLoad(set.load, previousLoad)) patches.push({ id: set.id, load: changed.load })
  }
  return patches
}
