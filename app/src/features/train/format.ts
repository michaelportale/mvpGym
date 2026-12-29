// Display text for the Train screens. Loads are stored as entered and shown in the settings unit.
import {
  displayLoad,
  type Load,
  type LoadBasis,
  loadLabelOf,
  type PlateLoad,
  type PlausibilityFlag,
  type SetKind,
  type Unit,
} from '@mvpgym/core'
import { loadWords, NOT_SET, repsWords, type SetRowState } from '../../a11y/labels.ts'

export { displayLoad }

/**
 * A finish-summary PR's set, shown and spoken: "30 kg assist × 8" on an assisted exercise (C8),
 * whose load is the assistance; an assisted set with none logged reads as no assistance.
 */
export function prSetText(
  pr: { load: Load | null; reps: number; assisted: boolean; basis?: LoadBasis | null },
  unit: Unit,
): { text: string; label: string } {
  const shown = displayLoad(pr.load, unit)
  const reps = repsWords(pr.reps)
  if (!pr.assisted) {
    const basis = pr.basis ?? null
    return {
      text: `${loadText(pr.load, unit, basis)} × ${pr.reps}`,
      label: `${loadWords(spokenLoad(pr.load, unit, basis), basis)}, ${reps}`,
    }
  }
  return shown === null
    ? { text: `No assist × ${pr.reps}`, label: `no assistance, ${reps}` }
    : {
        text: `${shown.value} ${shown.unit} assist × ${pr.reps}`,
        label: `${loadWords(shown, null)} of assistance, ${reps}`,
      }
}

/**
 * A load as shown, from core's one load label: "185 lb total", "70 lb each", "90 lb per side",
 * "Stack 120", "Setting 7"; plain "100 kg" without a basis; "No weight" when empty.
 */
export function loadText(load: Load | null, unit: Unit, basis?: LoadBasis | null): string {
  return loadLabelOf(load, basis ?? null, unit).text
}

/**
 * The load a spoken label is given: the display unit, except a stack or setting number, which is
 * said as logged (it is the number on the machine, not a weight to convert).
 */
export function spokenLoad(load: Load | null, unit: Unit, basis: LoadBasis | null): Load | null {
  return basis === 'stack' || basis === 'setting' ? load : displayLoad(load, unit)
}

/** The weight field while it is typed, under the same basis: "70 lb each", "Stack 120". */
export function typedLoadText(typed: string, unit: Unit, basis: LoadBasis | null): string {
  if (typed === '') return 'No weight'
  if (basis === 'stack') return `Stack ${typed}`
  if (basis === 'setting') return `Setting ${typed}`
  const suffix = basis === 'perSide' ? ' per side' : basis === null ? '' : ` ${basis}`
  return `${typed} ${unit}${suffix}`
}

/**
 * The weight in Focus, whose figure is too large to share a line with its unit: "62.5" under
 * "Weight, kg total". An empty one reads as empty reps do.
 */
export function largeLoad(
  typed: string,
  unit: Unit,
  basis: LoadBasis | null,
): { label: string; figure: string } {
  const suffix = basis === 'perSide' ? ' per side' : basis === null ? '' : ` ${basis}`
  const measure = basis === 'stack' || basis === 'setting' ? basis : `${unit}${suffix}`
  return { label: `Weight, ${measure}`, figure: typed === '' ? 'Not set' : typed }
}

/** "1 set", "3 sets". */
export const setsText = (n: number): string => `${n} ${n === 1 ? 'set' : 'sets'}`

/**
 * A set row's figures: "100 kg × 8", or plain words for an empty field ("100 kg, reps not set",
 * "Weight and reps not set"), never a dash.
 */
export function setRowText(
  load: Load | null,
  reps: number | null,
  unit: Unit,
  basis?: LoadBasis | null,
): string {
  if (load === null && reps === null) return `Weight and reps ${NOT_SET}`
  const weight = loadText(load, unit, basis)
  return reps === null ? `${weight}, reps ${NOT_SET}` : `${weight} × ${reps}`
}

export type RowCue = 'tick' | 'Next' | 'Draft' | 'Not saved'

/**
 * What marks a set row besides its colour (F4.7): a tick when done, "Next" on the current set,
 * and "Draft" or "Not saved" on typed values that are not logged.
 */
export function rowCues(state: SetRowState, draft: 'draft' | 'not_saved' | null): RowCue[] {
  const cues: RowCue[] = []
  if (draft !== null) cues.push(draft === 'draft' ? 'Draft' : 'Not saved')
  if (state === 'done') cues.push('tick')
  if (state === 'active') cues.push('Next')
  return cues
}

/** The parts of a set row that name it. */
export interface SetNaming {
  kind: SetKind
  number: number
  /** The k-th drop or burst under its set. */
  sub: number | null
  side: 'left' | 'right' | null
}

/** "set 2", "warm-up 1", "set 2, drop 1", "set 1, left side". */
export function setName(set: SetNaming): string {
  const base = `${set.kind === 'warmup' ? 'warm-up' : 'set'} ${set.number}`
  if ((set.kind === 'drop' || set.kind === 'burst') && set.sub !== null)
    return `${base}, ${set.kind} ${set.sub}`
  return set.side === null ? base : `${base}, ${set.side} side`
}

/** The row's short tag: "2", "W1", "2R", "2D1", "2B2". */
export function rowTag(set: SetNaming): string {
  const head = `${set.kind === 'warmup' ? 'W' : ''}${set.number}`
  if (set.kind === 'drop' && set.sub !== null) return `${head}D${set.sub}`
  if (set.kind === 'burst' && set.sub !== null) return `${head}B${set.sub}`
  return set.side === null ? head : `${head}${set.side === 'left' ? 'L' : 'R'}`
}

/** S15 plate line: "Per side: 25 + 15 kg", "Bar only", or the loadable load and the gap. */
export function plateText(plates: PlateLoad | null, unit: Unit): string | null {
  if (plates === null) return null
  if (plates.barOnly) return 'Bar only'
  const line = `Per side: ${plates.perSide.length === 0 ? 'none' : plates.perSide.join(' + ')} ${unit}`
  return plates.remainder > 0
    ? `${line}. Loads ${plates.loadable} ${unit}, ${plates.remainder} ${unit} short`
    : line
}

/**
 * The load to write after editing in the settings unit. An unchanged value keeps the load exactly
 * as it was entered (no conversion drift); a changed one is written in the settings unit.
 */
export function editedLoad(original: Load | null, value: number | null, unit: Unit): Load | null {
  if (value === null) return null
  if (displayLoad(original, unit)?.value === value) return original
  return { value, unit }
}

/** Elapsed time: "4:05", or "1:02:05" past an hour. Never negative. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** "21:47": the instant's wall time in the session's offset. */
export function wallTime(iso: string, offsetMinutes: number): string {
  return new Date(Date.parse(iso) + offsetMinutes * 60_000).toISOString().slice(11, 16)
}

const FLAG_TEXT: Record<PlausibilityFlag, string> = {
  load_jump: 'That weight is well above your recent best.',
  unit_mixup: 'That weight looks like it may be in the other unit.',
  reps_jump: 'That is far more reps than planned.',
}

/** The check-before-logging message for plausibility flags. */
export function flagMessage(flags: readonly PlausibilityFlag[]): string {
  return flags.map((flag) => FLAG_TEXT[flag]).join(' ')
}
