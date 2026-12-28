// Spoken text for VoiceOver, built in one place so it can be tested and never drifts (F4.1).
// Labels read as words: no symbols, dashes or unit shorthand.
import { type Load, type LoadBasis, loadLabelOf, type RirChip } from '@mvpgym/core'

export const NOT_SET = 'not set'

/**
 * A load in words, from core's one load label: "75 pounds total", "30 pounds each", "90 pounds
 * per side", "stack 120", "setting 7"; plain "75 pounds" without a basis (a body weight, a
 * volume); "weight not set" when empty. The load is spoken in the unit it is given in.
 */
export function loadWords(load: Load | null, basis: LoadBasis | null): string {
  return loadLabelOf(load, basis, load?.unit ?? 'kg').words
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
  basis: LoadBasis | null
  reps: number | null
  state: SetRowState
  /** Last time's values, read as part of the same stop. */
  previous?: { load: Load | null; basis: LoadBasis | null; reps: number | null } | null
  /** A warm-up row reads "Warm-up 1" instead of "Set 1". */
  warmup?: boolean
  /** The logged reps in reserve, read after the state. */
  rir?: number | null
  /** A drop or burst row: "Set 2, drop 1". */
  child?: { kind: 'drop' | 'burst'; index: number } | null
  /** One side of a per-side pair: "Set 1, right side". */
  side?: 'left' | 'right' | null
}

/** One VoiceOver stop per set row: "Set 2, 75 pounds each, 8 reps, done". */
export function setRowLabel(row: SetRowLabelInput): string {
  const parts = [`${row.warmup === true ? 'Warm-up' : 'Set'} ${row.index}`]
  if (row.child) parts.push(`${row.child.kind} ${row.child.index}`)
  if (row.side) parts.push(`${row.side} side`)
  parts.push(loadWords(row.load, row.basis), repsWords(row.reps), STATE_WORDS[row.state])
  if (row.rir != null) parts.push(rirWords(row.rir))
  if (row.previous)
    parts.push(
      `previous ${loadWords(row.previous.load, row.previous.basis)}`,
      repsWords(row.previous.reps),
    )
  return parts.join(', ')
}

/**
 * A day in the plan's week, one stop: "Wednesday 30 December, Pull, 5 exercises, today". Every
 * state is read, though the row shows only the most telling one.
 */
export function weekDayLabel(day: {
  /** "Wednesday 30 December" */
  date: string
  /** The workout, "Rest" or "Add workout". */
  name: string
  /** "5 exercises"; null when nothing is planned. */
  exercises: string | null
  today: boolean
  done: boolean
  changed: boolean
}): string {
  return [
    day.date,
    day.name,
    day.exercises,
    day.today && 'today',
    day.done && 'done',
    day.changed && 'changed',
  ]
    .filter((part) => part !== null && part !== false)
    .join(', ')
}

/** An exercise's planned sets: "3 sets of 8 to 12 reps", "3 sets of 12, 8, max reps". */
export function setsWords(item: {
  targetSets: number
  reps: { min: number; max: number }
  pyramid?: readonly { reps: number | null }[] | null | undefined
}): string {
  const count = item.pyramid?.length ?? item.targetSets
  const { min, max } = item.reps
  const reps = item.pyramid
    ? item.pyramid.map((set) => set.reps ?? 'max').join(', ')
    : min === max
      ? min
      : `${min} to ${max}`
  return `${count} ${count === 1 ? 'set' : 'sets'} of ${reps} reps`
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

/** "2 reps in reserve", "1 rep in reserve"; 5 and up reads "5 or more" like the 5+ chip. */
export function rirWords(rir: number): string {
  if (rir >= 5) return '5 or more reps in reserve'
  return `${rir} ${rir === 1 ? 'rep' : 'reps'} in reserve`
}

/** A reps-in-reserve chip: "2 reps in reserve", "5 or more reps in reserve". */
export function rirChipLabel(chip: RirChip): string {
  return rirWords(chip === '5+' ? 5 : chip)
}

function durationWords(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const parts: string[] = []
  if (h > 0) parts.push(`${h} ${h === 1 ? 'hour' : 'hours'}`)
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`)
  if (s > 0 || total === 0) parts.push(`${s} ${s === 1 ? 'second' : 'seconds'}`)
  return parts.join(' ')
}

/** The rest dock: "Rest, 1 minute 23 seconds left", "Rest paused, 10 seconds left", "Rest done". */
export function restLabel(phase: 'running' | 'paused' | 'over', remainingMs: number): string {
  if (phase === 'over') return 'Rest done'
  return `${phase === 'paused' ? 'Rest paused' : 'Rest'}, ${durationWords(remainingMs)} left`
}

/** A pyramid set's optional planned weight field: "Set 2 weight in kilograms, optional". */
export function pyramidLoadLabel(index: number, unit: 'kg' | 'lb'): string {
  return `Set ${index + 1} weight in ${unit === 'kg' ? 'kilograms' : 'pounds'}, optional`
}

/** The exercise stills block: "Barbell Curl, photos of the start and end positions, showing the start". */
export function exerciseStillsLabel(name: string, frame: number): string {
  return `${name}, photos of the start and end positions, showing the ${frame === 0 ? 'start' : 'end'}`
}

/** Hint on the stills under Reduce Motion, where a tap swaps the frame. */
export const STILLS_TOGGLE_HINT = 'Shows the other position'

/** "Code A B 0 D E, 1 2 3 4 5": a friend code read one character at a time. */
export function friendCodeLabel(code: string): string {
  return `Code ${code
    .split('-')
    .map((part) => part.split('').join(' '))
    .join(', ')}`
}

/** The session clock: "Elapsed 4 minutes 5 seconds". */
export function elapsedLabel(ms: number): string {
  return `Elapsed ${durationLabel(ms)}`
}

/** A keypad load chip: "Minus 2.5 kilograms", "Plus 10 pounds". */
export function loadStepLabel(steps: number, amount: number, unit: 'kg' | 'lb'): string {
  return `${steps < 0 ? 'Minus' : 'Plus'} ${loadWords({ value: amount, unit }, null)}`
}

/** The one-tap Done button: "Done, left side, 20 pounds each, 8 reps". */
export function doneLabel(input: {
  load: Load | null
  basis: LoadBasis | null
  reps: number | null
  side?: 'left' | 'right' | null
}): string {
  const parts = ['Done']
  if (input.side) parts.push(`${input.side} side`)
  parts.push(loadWords(input.load, input.basis), repsWords(input.reps))
  return parts.join(', ')
}

/** The warm-up offer: "Warm up first: 40 kilograms for 5 reps, then 60 kilograms for 3 reps". */
export function warmupLabel(
  sets: readonly { load: Load | null; reps: number | null }[],
  basis: LoadBasis | null = null,
): string {
  const each = sets.map((set) => `${loadWords(set.load, basis)} for ${repsWords(set.reps)}`)
  return `Warm up first: ${each.join(', then ')}`
}

/** A duration in words: "1 hour 2 minutes 3 seconds", "1 hour". */
export function durationLabel(ms: number): string {
  return durationWords(Math.floor(Math.max(0, ms) / 1000) * 1000)
}

/** A logged load and reps: "100 kilograms, 5 reps", "20 pounds each, 1 rep". */
export function performanceLabel(
  load: Load | null,
  basis: LoadBasis | null,
  reps: number | null,
): string {
  return `${loadWords(load, basis)}, ${repsWords(reps)}`
}

/**
 * A list row's one VoiceOver stop: title, detail, value, each in its spoken form when given, else
 * the shown text made speakable (units and "×" in words, " · " as a pause).
 */
/**
 * Shown text with its unit shorthand and symbols in words: "100 kg × 5" reads "100 kilograms,
 * 5 reps", "1 h 5 min" reads "1 hour 5 minutes", " · " reads as a pause. A safety net for rows
 * built from display text; screens that know the figures pass words from the builders above.
 */
export function speakable(shown: string): string {
  const plural = (n: string, one: string, many: string) => `${n} ${Number(n) === 1 ? one : many}`
  return shown
    .replaceAll(' · ', ', ')
    .replace(/(\d+(?:\.\d+)?) kg\b/g, (_, n: string) => plural(n, 'kilogram', 'kilograms'))
    .replace(/(\d+(?:\.\d+)?) lbs?\b/g, (_, n: string) => plural(n, 'pound', 'pounds'))
    .replace(/ × (\d+)/g, (_, n: string) => `, ${plural(n, 'rep', 'reps')}`)
    .replace(/(\d+) h\b/g, (_, n: string) => plural(n, 'hour', 'hours'))
    .replace(/(\d+) min\b/g, (_, n: string) => plural(n, 'minute', 'minutes'))
}

export function listRowLabel(row: {
  title: string
  detail?: string | undefined
  value?: string | undefined
  detailLabel?: string | undefined
  valueLabel?: string | undefined
}): string {
  const detail = row.detailLabel ?? (row.detail === undefined ? undefined : speakable(row.detail))
  const value = row.valueLabel ?? (row.value === undefined ? undefined : speakable(row.value))
  return [speakable(row.title), detail, value].filter((part) => part !== undefined).join(', ')
}
