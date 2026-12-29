// The Train session model (app Task 4; session spec S1-S4, S9; owner decisions D2, D4, D5, D7).
// Every write goes through engine.mutate with a training mutation; the rules come from core
// (planSession, fillForwardPatches, checkSet, completeBlocker, freezeState, insertPositions, ...).
// Screens stay thin: they read sessionView and call these functions.
import {
  assembleRoutine,
  assembleWorkouts,
  carryForwardPatches,
  checkSet,
  cleanNumber,
  completeBlocker,
  convert,
  cursorSet,
  defaultBar,
  defaultFinishEnd,
  defaultStep,
  type Exercise,
  type ExerciseLookup,
  exerciseLookup,
  fillForwardPatches,
  findPrEvents,
  freezeState,
  insertPositions,
  isFinished,
  isOver,
  type Load,
  type LoadBasis,
  type LoadContext,
  type LoadMeans,
  type LoadSource,
  lastActivityMs,
  loadBasis,
  loadMeansOf,
  loadPrefill,
  machineOf,
  moveWithGroups,
  nextBurstReps,
  nextSession,
  nextSessionLine,
  normalizeGroups,
  openWorkoutId,
  type PlannedExercise,
  type PlateLoad,
  type PlausibilityFlag,
  type PrEvent,
  planDrops,
  planItem,
  plannedMeans,
  planRow,
  planSession,
  plateLine,
  type Rest,
  type Routine,
  type RoutineItem,
  type RowReader,
  restSecondsFor,
  restsAfterSet,
  rounds,
  roundToIncrement,
  routineSlot,
  ruleValue,
  type SetKind,
  type SetLog,
  type SyncEngine,
  setLoadMeans,
  setRow,
  sortRoutines,
  startRest,
  startSessionMutations,
  stationRow,
  type TrainingRow,
  type Unit,
  undoneSets,
  type WarmupSet,
  type Workout,
  warmupPromptFor,
  withLoadMeans,
  workoutVolumeKg,
} from '@mvpgym/core'
import { stationsHere } from '../plan/stations-model.ts'
import { loadText } from './format.ts'
import { newRowId } from './ids.ts'
import type { Draft, LoadNote, SessionLayout, SessionStore } from './session-store.ts'

/** A set row as stored: a SetLog plus its workout and position. */
type SetRowData = SetLog & { workoutId: string; position: number }

export interface WriteOpts {
  /** Now, as an ISO timestamp with the device offset (clock.ts). */
  now: string
  /** Extra device-local activity for the freeze rule (tests; the store supplies the real one). */
  activityMs?: number | null
  /** Device-local drafts and session UI state (S1, S2 Resume). */
  store?: SessionStore
}

/** The set was deleted under an open editor (a sync or an agent): nothing was written. */
export type SetGone = { status: 'gone' }
const GONE: SetGone = { status: 'gone' }

export type Refusal =
  /** D2: the session is frozen; nothing was written. Offer Resume, Finish or Discard. */
  | { status: 'frozen' }
  /** A local write failed (for example storage full); anything already written was rolled back. */
  | { status: 'failed'; error: unknown }

type UndoOp =
  | { kind: 'update'; id: string; before: Record<string, unknown> }
  | { kind: 'added'; id: string }
  | { kind: 'removed'; row: SetRowData }
  | { kind: 'workout'; id: string; before: Record<string, unknown> }
  | { kind: 'item'; id: string; before: Record<string, unknown> }
  | { kind: 'started'; id: string }

/** Everything one action changed, so Undo can put it back. */
export interface UndoToken {
  workoutId: string
  ops: UndoOp[]
  /** S1: device-local drafts the action cleared, so Undo can put them back. */
  drafts?: Draft[]
  /** C2: sets whose swap record this action wrote, so Undo can forget it. */
  swapped?: string[]
}

export type Saved = { status: 'saved'; undo: UndoToken }

// ---------------------------------------------------------------------------------------------
// Reading

export function workoutsOf(view: RowReader): Workout[] {
  return assembleWorkouts(view.list('workouts'), view.list('sets'))
}

export function lookupOf(view: RowReader): ExerciseLookup {
  return exerciseLookup(view.list('exercises'))
}

/**
 * Step 3d: what a set's load is, for display (core loadBasis), reading each station once. History
 * keeps an archived station, and it still says how its numbers were read.
 */
export function basisLookup(
  view: RowReader,
): (
  set: { loadMeans?: LoadMeans | null; stationId?: string | null },
  exercise: Exercise | null | undefined,
) => LoadBasis | null {
  const stations = new Map<string, ReturnType<typeof stationRow.parse> | null>()
  const stationOf = (id: string) => {
    if (!stations.has(id)) {
      const parsed = stationRow.safeParse(view.readArchived('stations', id))
      stations.set(id, parsed.success ? parsed.data : null)
    }
    return stations.get(id) ?? null
  }
  return (set, exercise) =>
    loadBasis(set, exercise, typeof set.stationId === 'string' ? stationOf(set.stationId) : null)
}

/**
 * Step 3d: what a load planned for an exercise at a station will be, before any set carries it
 * (a "next time" line): the meaning a new set there would be stamped with, then its basis.
 */
export function plannedBasis(
  view: RowReader,
  exercise: Exercise | null | undefined,
  stationId: string | null | undefined,
): LoadBasis | null {
  const parsed =
    typeof stationId === 'string'
      ? stationRow.safeParse(view.readArchived('stations', stationId))
      : null
  const station = parsed?.success ? parsed.data : null
  return loadBasis(withLoadMeans({}, exercise, station), exercise, station)
}

/**
 * Routine items as a session here uses them: an item's station is kept only when it is a live
 * station at the current gym (`stationsHere`). Everything that plans or writes an item's sets
 * goes through this, so the load it plans and the station it writes always agree.
 */
export function itemsHere<Item extends { stationId?: string | null }>(
  view: RowReader,
  items: readonly Item[],
): Item[] {
  const here = new Set(stationsHere(view).map((station) => station.id))
  return items.map((item) =>
    typeof item.stationId === 'string' && !here.has(item.stationId)
      ? { ...item, stationId: null }
      : item,
  )
}

/** A station row, live or archived (history keeps a deleted station); null without one. */
function stationAt(view: RowReader, stationId: string | null | undefined) {
  if (typeof stationId !== 'string') return null
  const parsed = stationRow.safeParse(view.readArchived('stations', stationId))
  return parsed.success ? parsed.data : null
}

/** Step 3e: what a load for an exercise at a station is compared with: its meaning and machine. */
function loadTarget(view: RowReader, exercise: Exercise, stationId: string | null): LoadContext {
  return {
    exerciseId: exercise.id,
    loadMeans: withLoadMeans({}, exercise, stationAt(view, stationId)).loadMeans,
    machine: machineOf({ stationId }, exercise),
  }
}

/**
 * Step 3e: "different machine" for a block at a station that has no history of its own for the
 * exercise, when its loads came from the exercise's history elsewhere. Null otherwise.
 */
export function machineNote(
  view: RowReader,
  workoutId: string,
  exerciseId: string,
  stationId: string | null,
): string | null {
  const exercise = lookupOf(view)(exerciseId)
  if (exercise === undefined || stationId === null) return null
  const target = loadTarget(view, exercise, stationId)
  if (target.machine == null) return null
  let elsewhere = false
  for (const row of view.list('sets')) {
    if (row.exerciseId !== exerciseId || row.workoutId === workoutId) continue
    if (row.kind !== 'working' || row.completedAt == null) continue
    // Only history under the block's own meaning is ever read (a per-side number is no total).
    if (setLoadMeans(setRow.parse(row), exercise) !== target.loadMeans) continue
    if (row.stationId === target.machine) return null
    elsewhere = true
  }
  return elsewhere ? DIFFERENT_MACHINE : null
}

export const DIFFERENT_MACHINE =
  'No history on this machine yet. Loads are from a different machine.'

/** Why time away changed the planned loads, or null when it did not. */
function timeOffText(recommendation: PlannedExercise['recommendation']): string | null {
  const { layoffDays, decision, load } = recommendation
  if (layoffDays === null) return null
  const weeks = Math.floor(layoffDays / 7)
  if (decision === 'no_history') return `${weeks} weeks off: pick a light load to start again.`
  if (load === null) return `${weeks} weeks off: the reps start lower.`
  return decision === 'deload'
    ? `${weeks} weeks off: the load starts lighter.`
    : `${weeks} weeks off: the load stays where it was.`
}

/**
 * Keeps each block's time-off note with the loads it explains, so the screen never plans again to
 * show it. Best effort, like the block records: without it the loads are right but unexplained.
 */
function recordLoadNotes(
  store: SessionStore | undefined,
  workoutId: string,
  plan: readonly PlannedExercise[],
  blocksOfSets: readonly (readonly { id: string }[])[],
): void {
  const notes = plan.flatMap(({ item, recommendation, sets }, at) => {
    const text = item.pyramid ? null : timeOffText(recommendation)
    if (text === null) return []
    return sets.flatMap((set, i) => {
      const setId = blocksOfSets[at]?.[i]?.id
      return setId === undefined || set.kind !== 'working'
        ? []
        : [{ setId, exerciseId: item.exerciseId, load: set.load, text }]
    })
  })
  if (notes.length === 0) return
  try {
    store?.saveLoadNotes(workoutId, notes)
  } catch {
    // The session itself is saved.
  }
}

/**
 * Why the loads of these sets are lighter, or did not go up, after time away. Null when time off
 * changed nothing, or once the loads it was about are replaced (a swap, another machine).
 */
export function timeOffNote(
  view: RowReader,
  store: Pick<SessionStore, 'loadNotes'>,
  workoutId: string,
  setIds: readonly string[],
): string | null {
  let notes: LoadNote[]
  try {
    notes = store.loadNotes(workoutId)
  } catch {
    return null
  }
  const applies = notes.find(({ setId, exerciseId, load }) => {
    const row = setIds.includes(setId) ? view.read('sets', setId) : undefined
    if (row === undefined || row.exerciseId !== exerciseId) return false
    const now = (row.load ?? null) as Load | null
    return now?.value === load?.value && now?.unit === load?.unit
  })
  return applies?.text ?? null
}

/** One workout with its sets, without assembling the whole history. */
export function workoutOf(view: RowReader, workoutId: string): Workout | null {
  const row = view.read('workouts', workoutId)
  if (row === undefined) return null
  const sets = view.list('sets').filter((set) => set.workoutId === workoutId)
  return assembleWorkouts([row], sets)[0] ?? null
}

/** The id of the workout still in progress (core's openWorkoutId), or null. Cheap: no sets. */
export function activeWorkoutId(view: RowReader): string | null {
  return openWorkoutId(
    view.list('workouts').map((row) => ({
      id: row.id,
      startedAt: String(row.startedAt),
      endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
    })),
  )
}

/** The workout still in progress, or null. */
export function activeWorkout(view: RowReader): Workout | null {
  const id = activeWorkoutId(view)
  return id === null ? null : workoutOf(view, id)
}

/** Every live routine in the Plan tab's order (core sortRoutines). */
export function routinesOf(view: RowReader): Routine[] {
  const items = view.list('routine_items')
  return sortRoutines(view.list('routines').map((row) => assembleRoutine(row, items)))
}

/** The start screen's "next up" card, from the plan (core's nextSession); null when none. */
export function nextUp(
  view: RowReader,
  nowIso: string,
): { routineId: string; title: string; detail: string } | null {
  const row = view.list('plan')[0]
  if (row === undefined) return null
  const routines = routinesOf(view)
  const today = nowIso.slice(0, 10)
  const next = nextSession(planRow.parse(row), routines, workoutsOf(view), {
    today,
    nowIso,
    activeWorkoutId: null,
  })
  if (next === null) return null
  const line = nextSessionLine(next, {
    today,
    nameOf: (id) => routines.find((r) => r.id === id)?.name,
    hasRoutines: routines.length > 0,
  })
  return { routineId: next.routineId, ...line }
}

function setRowsOf(view: RowReader, workoutId: string): SetRowData[] {
  return view
    .list('sets')
    .filter((row) => row.workoutId === workoutId)
    .map((row) => setRow.parse(row) as SetRowData)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export interface SessionSet {
  id: string
  /**
   * 1-based number within its exercise block (a per-side pair shares one number). Warm-ups are
   * numbered on their own (W1, W2), so the working sets still read 1, 2, 3.
   */
  number: number
  kind: SetKind
  /** The k-th drop (S13) or burst (S14) under its set, from 1; null for any other row. */
  sub: number | null
  /** The main set of a drop or burst, or the left row of a per-side pair. */
  parentId: string | null
  load: Load | null
  reps: number | null
  /** Reps in reserve as stored (S9); null when not entered. */
  rir: number | null
  side: 'left' | 'right' | null
  /**
   * Step 3d: what the load is (a total, each, a side, a stack or setting number), from the set's
   * own snapshot and its station; null for assistance and bodyweight work.
   */
  basis: LoadBasis | null
  done: boolean
  /**
   * S17: while a per-side pair is half-done, the logged side's load and reps are locked, and the
   * open side shares its load (reps stay editable). Undo that side (Mark not done) to change it.
   */
  locked: { load: boolean; reps: boolean }
  /** S1: typed values not logged; shown in draft style, never counted or synced. */
  draft: { load: Load | null; reps: number | null; rir: number | null; notSaved: boolean } | null
  /** A done set's typed correction that was not saved: shown in its editor, never as the log. */
  correction: SessionSet['draft']
  /** The machine its load belongs to; null for free weights (core machineOf). */
  machine: string | null
}

export interface ExerciseGroup {
  /** The block's first set id: stable while the block exists. */
  key: string
  exerciseId: string
  name: string
  exercise: Exercise | null
  /** D5: the routine item this block came from; its note is the pinned exercise note. */
  item: RoutineItem | null
  /** S12: the superset this exercise belongs to, shared with its partners; null when alone. */
  superset: string | null
  sets: SessionSet[]
}

export interface SessionView {
  workout: Workout
  groups: ExerciseGroup[]
  /**
   * S1, S12, S17: the open side of a half-done per-side pair, else the first set not done in
   * superset round order (core cursorSet); null when every set is done.
   */
  currentSetId: string | null
  /** Every set id in next-set order: superset rounds, drops and second sides after their set. */
  order: string[]
  doneCount: number
  undoneCount: number
  volume: { kg: number; partial: boolean }
}

/** The other side of a per-side row, or undefined. */
function partnerOf<
  T extends { id: string; side?: 'left' | 'right' | null; parentId?: string | null },
>(rows: readonly T[], row: T): T | undefined {
  if (row.side === 'right') return rows.find((other) => other.id === row.parentId)
  if (row.side === 'left')
    return rows.find((other) => other.side === 'right' && other.parentId === row.id)
  return undefined
}

/** S17: what a half-done pair locks on this row. */
function sideLock(rows: readonly SetRowData[], row: SetRowData): { load: boolean; reps: boolean } {
  const partner = partnerOf(rows, row)
  if (partner === undefined) return { load: false, reps: false }
  const done = row.completedAt !== null
  const half = done !== (partner.completedAt !== null)
  return { load: half, reps: half && done }
}

/** A block's superset group: any of its rows' (a warm-up added before supersets may lack it). */
function groupOf(block: readonly SetRowData[]): string | null {
  return block.find((row) => row.group != null)?.group ?? null
}

const NO_BLOCKS: ReadonlyMap<string, string> = new Map()

/**
 * Consecutive rows of one exercise form a block; a repeated exercise makes a new block. Two
 * adjacent blocks of the same exercise (two routine items, or an exercise added after itself)
 * stay apart by the block the session store recorded for each set. A set with no record (added
 * to a block later, or every set on another device) joins its neighbour: a warm-up the block of
 * the set after it (warm-ups lead their block), any other set the block before it.
 */
function blocks(
  rows: readonly SetRowData[],
  recorded: ReadonlyMap<string, string> = NO_BLOCKS,
): SetRowData[][] {
  const sameAs = (i: number, j: number) => rows[j]?.exerciseId === rows[i]?.exerciseId
  const keys: string[] = []
  const keyAt = (i: number): string => {
    const row = rows[i] as SetRowData
    const own = recorded.get(row.id)
    if (own !== undefined) return own
    if (row.kind === 'warmup')
      for (let j = i + 1; j < rows.length && sameAs(i, j); j++) {
        const next = rows[j] as SetRowData
        if (next.kind === 'warmup' && !recorded.has(next.id)) continue
        const key = recorded.get(next.id)
        if (key !== undefined) return key
        break
      }
    return i > 0 && sameAs(i, i - 1) ? (keys[i - 1] as string) : row.id
  }
  const out: SetRowData[][] = []
  rows.forEach((row, i) => {
    keys.push(keyAt(i))
    const last = out[out.length - 1]
    if (last !== undefined && sameAs(i, i - 1) && keys[i] === keys[i - 1]) last.push(row)
    else out.push([row])
  })
  return out
}

/**
 * Device-local session records the block rules read: C2 this-workout swaps (S20) and the block
 * each set was made for. Absent on another device.
 */
type SwapSources = Pick<SessionStore, 'swappedFrom' | 'setBlocks'>

/** The recorded block of each set of the session; best effort (the store is local). */
function recordedOf(
  local: SwapSources | undefined,
  workoutId: string,
): ReadonlyMap<string, string> {
  try {
    return local?.setBlocks(workoutId) ?? NO_BLOCKS
  } catch {
    return NO_BLOCKS
  }
}

/** Records each new block's sets under its first set's id; best effort (the store is local). */
function recordBlocks(
  store: SessionStore | undefined,
  workoutId: string,
  blocksOfSets: readonly (readonly { id: string }[])[],
): void {
  if (store === undefined) return
  try {
    store.assignBlocks(
      workoutId,
      blocksOfSets.flatMap((sets) => {
        const first = sets[0]
        return first === undefined ? [] : sets.map((set) => [set.id, first.id] as const)
      }),
    )
  } catch {
    // Without the record, adjacent blocks of one exercise read as one (as on another device).
  }
}

/** The exercise a this-workout swap replaced on a set, or null; best effort (the store is local). */
function swapSourceOf(swaps: SwapSources | undefined) {
  return (setId: string): string | null => {
    try {
      return swaps?.swappedFrom(setId) ?? null
    } catch {
      return null
    }
  }
}

/**
 * The n-th block of an exercise maps to the n-th routine item of that exercise. C2: a block whose
 * rows were swapped this workout only counts as the exercise it replaced, so it keeps that item
 * (rest, note, RIR, drops, step); when the replaced exercise's logged sets sit right before it
 * (one block split by the swap), both halves share that item. Two blocks recorded as different are
 * no halves of one. Blocks never swapped are unaffected.
 */
function itemsForBlocks(
  routine: Routine | null,
  groups: readonly SetRowData[][],
  sourceOf: (setId: string) => string | null = () => null,
  recorded: ReadonlyMap<string, string> = NO_BLOCKS,
) {
  const seen = new Map<string, number>()
  const itemsOf = (id: string) => routine?.items.filter((item) => item.exerciseId === id) ?? []
  const blockOf = (rows: readonly SetRowData[]) =>
    rows.map((row) => recorded.get(row.id)).find((block) => block !== undefined)
  /** The exercise a block's rows replaced this workout, if any. */
  const replacedIn = (rows: readonly SetRowData[]) =>
    rows
      .map((row) => sourceOf(row.id))
      .find((source): source is string => source !== null && source !== rows[0]?.exerciseId)
  const left = (id: string) => itemsOf(id).length - (seen.get(id) ?? 0)
  const position = (item: RoutineItem) => routine?.items.indexOf(item) ?? 0
  /** How many blocks from `start` on are, or were before a swap, `id`; two halves count once. */
  const claims = (id: string, start: number) =>
    new Set(
      groups.flatMap((rows, i) =>
        i >= start && (replacedIn(rows) ?? rows[0]?.exerciseId) === id ? [blockOf(rows) ?? i] : [],
      ),
    ).size
  let previous: { key: string; item: RoutineItem | null; block: string | undefined } | null = null
  return groups.map((rows, at) => {
    const exerciseId = rows[0]?.exerciseId ?? ''
    const from = replacedIn(rows)
    const block = blockOf(rows)
    const apart = block !== undefined && previous?.block !== undefined && block !== previous.block
    if (from !== undefined && previous?.key === from && !apart) return previous.item
    const next = (id: string) => itemsOf(id)[seen.get(id) ?? 0]
    const old = from === undefined ? undefined : next(from)
    const own = next(exerciseId)
    let key = exerciseId
    if (from !== undefined && old !== undefined) {
      // A plan updated to the new exercise has fewer items of the old one than blocks that claim
      // them. This block then takes whichever of the two comes first in the routine.
      const contested = own !== undefined && claims(from, at + 1) > left(from) - 1
      key = contested && position(own) < position(old) ? exerciseId : from
    }
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    const item = itemsOf(key)[n] ?? null
    previous = { key, item, block }
    return item
  })
}

function routineOf(view: RowReader, routineId: string | null): Routine | null {
  if (routineId === null) return null
  const row = view.read('routines', routineId)
  return row ? assembleRoutine(row, view.list('routine_items')) : null
}

/**
 * The session as the screens show it. `pointer` is a set the user made current (S19 "Set
 * current", or the marker advanced after a log); it is used while that set is still undone.
 * `swaps` (the session store) lets a this-workout swap keep its routine item (C2).
 */
export function sessionView(
  view: RowReader,
  workoutId: string,
  drafts: readonly Draft[] = [],
  pointer: string | null = null,
  swaps?: SwapSources,
): SessionView | null {
  const workout = workoutOf(view, workoutId)
  if (workout === null) return null
  const lookup = lookupOf(view)
  const rows = setRowsOf(view, workoutId)
  const grouped = blocks(rows, recordedOf(swaps, workoutId))
  const items = itemsForBlocks(
    routineOf(view, workout.routineId),
    grouped,
    swapSourceOf(swaps),
    recordedOf(swaps, workoutId),
  )
  const draftOf = new Map(drafts.map((d) => [d.setId, d]))
  const basisOf = basisLookup(view)
  const groups = grouped.map((block, index): ExerciseGroup => {
    const first = block[0] as SetRowData
    const exercise = lookup(first.exerciseId) ?? null
    let number = 0
    let warmups = 0
    const children = new Map<string, number>()
    return {
      key: first.id,
      exerciseId: first.exerciseId,
      name: exercise?.name ?? 'Unknown exercise',
      exercise,
      item: items[index] ?? null,
      superset: groupOf(block),
      sets: block.map((row) => {
        const warmup = row.kind === 'warmup'
        // A right side, drop or burst hangs off its parent and shares its number.
        const head = row.parentId == null
        if (head && warmup) warmups += 1
        else if (head) number += 1
        const child = row.kind === 'drop' || row.kind === 'burst'
        const sub = child ? (children.get(row.parentId ?? '') ?? 0) + 1 : null
        if (child) children.set(row.parentId ?? '', sub ?? 0)
        const typed = draftOf.get(row.id)
        const values =
          typed === undefined
            ? null
            : { load: typed.load, reps: typed.reps, rir: typed.rir, notSaved: typed.notSaved }
        return {
          id: row.id,
          number: warmup ? warmups : number,
          kind: row.kind,
          sub,
          parentId: row.parentId ?? null,
          load: row.load,
          reps: row.reps,
          rir: row.rir,
          side: row.side ?? null,
          basis: basisOf(row, exercise),
          done: row.completedAt !== null,
          locked: sideLock(rows, row),
          draft: row.completedAt === null ? values : null,
          correction: isCorrection(row, typed) ? values : null,
          machine: exercise === null ? null : machineOf(row, exercise),
        }
      }),
    }
  })
  const undone = undoneSets(rows)
  const pointed = rows.find((row) => row.id === pointer && row.completedAt === null)
  return {
    workout,
    groups,
    currentSetId: pointed?.id ?? cursorSet(rows)?.id ?? null,
    order: rounds(rows)
      .flat()
      .map((row) => row.id),
    doneCount: rows.length - undone.length,
    undoneCount: undone.length,
    volume: workoutVolumeKg(rows, lookup),
  }
}

/** Routine items with no block in the session (removed, say): they can be added back, planned. */
export function missingItems(
  view: RowReader,
  workoutId: string,
  swaps?: SwapSources,
): RoutineItem[] {
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  if (routine === null) return []
  const used = new Set(
    itemsForBlocks(
      routine,
      blocks(setRowsOf(view, workoutId), recordedOf(swaps, workoutId)),
      swapSourceOf(swaps),
      recordedOf(swaps, workoutId),
    ).flatMap((i) => (i ? [i.id] : [])),
  )
  return routine.items.filter((item) => !used.has(item.id))
}

/**
 * The session's last activity (S2): start, completed sets and an explicit Resume, then each draft
 * change in time order, but only while the session was still live when it was written. A draft
 * typed into a session that had already frozen overnight never lifts the freeze; only a logged
 * write or Resume does.
 */
export function sessionActivityMs(workout: Workout, opts: Omit<WriteOpts, 'now'>): number {
  const explicit: number[] = []
  if (opts.activityMs != null) explicit.push(opts.activityMs)
  const resumed = opts.store?.ui(workout.id).resumedAtMs ?? null
  if (resumed !== null) explicit.push(resumed)
  let last = lastActivityMs(workout, explicit.length === 0 ? null : Math.max(...explicit))
  const drafts = (opts.store?.draftsFor(workout.id) ?? [])
    .map((draft) => draft.updatedAtMs)
    .sort((x, y) => x - y)
  for (const at of drafts) {
    if (at > last && freezeState(workout, last, at) === 'live') last = at
  }
  return last
}

/** D2 at write time: frozen when an idle gap of 4 h or more crosses local midnight. */
export function freezeOf(view: RowReader, workoutId: string, opts: WriteOpts): 'live' | 'frozen' {
  const workout = workoutOf(view, workoutId)
  if (workout === null) return 'live'
  return freezeState(workout, sessionActivityMs(workout, opts), Date.parse(opts.now))
}

/** D4: the training defaults that live in synced settings; null means "use the register's". */
export interface TrainingSettings {
  restSeconds: number | null
  burstRestSeconds: number | null
  bar: Load | null
  /** The gym's plate sizes (S15), heaviest first, in `unit`. */
  plates: { unit: Unit; sizes: number[] } | null
}

export function trainingSettings(view: RowReader): TrainingSettings {
  const row = view.list('settings')[0]
  const seconds = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
  const bar = row?.bar as { value?: unknown; unit?: unknown } | null | undefined
  const plates = row?.plates as { sizes?: unknown; unit?: unknown } | null | undefined
  const sizes = Array.isArray(plates?.sizes)
    ? plates.sizes.filter((size): size is number => typeof size === 'number' && size > 0)
    : []
  return {
    restSeconds: seconds(row?.restSeconds),
    burstRestSeconds: seconds(row?.burstRestSeconds),
    plates:
      sizes.length > 0 && (plates?.unit === 'kg' || plates?.unit === 'lb')
        ? { unit: plates.unit, sizes }
        : null,
    bar:
      bar != null && typeof bar.value === 'number' && (bar.unit === 'kg' || bar.unit === 'lb')
        ? { value: bar.value, unit: bar.unit }
        : null,
  }
}

/**
 * S15: the per-side plates for `load` on this set, or null: not a barbell, no load, or a finished
 * workout being corrected. The bar and plate sizes are the settings ones (D4) in the load's unit,
 * else the defaults.
 */
export function plateLineFor(
  view: RowReader,
  workoutId: string,
  setId: string,
  load: Load | null,
): PlateLoad | null {
  const workout = view.read('workouts', workoutId)
  const set = view.read('sets', setId)
  if (load === null || workout === undefined || workout.endedAt != null || set === undefined)
    return null
  const exercise = lookupOf(view)(String(set.exerciseId))
  if (exercise === undefined || defaultBar(exercise, load.unit) === null) return null
  const { bar, plates } = trainingSettings(view)
  const barOpt = bar === null ? {} : { bar: convert(bar.value, bar.unit, load.unit) }
  // Sizes that round to nothing in the load's unit are dropped; none left means the default set.
  const sizes = (plates?.sizes ?? [])
    .map((size) =>
      cleanNumber(roundToIncrement(convert(size, plates?.unit ?? load.unit, load.unit), 0.01)),
    )
    .filter((size) => size > 0)
  try {
    return plateLine(exercise, load, { ...barOpt, ...(sizes.length > 0 ? { plates: sizes } : {}) })
  } catch (error) {
    // A setting core refuses (it runs while rendering the set) falls back to the defaults.
    if (!(error instanceof RangeError)) throw error
    return plateLine(exercise, load)
  }
}

/**
 * S4: the rest that logging `setId` starts, or null (a warm-up, or a superset round not yet
 * closed). Its length is the block's routine item rest (the longest in its superset), else the
 * settings default, else the register's 120 s.
 */
export function restAfterLog(
  view: RowReader,
  workoutId: string,
  setId: string,
  nowMs: number,
  swaps?: SwapSources,
): Rest | null {
  const rows = setRowsOf(view, workoutId)
  const set = rows.find((row) => row.id === setId)
  // Rest follows a closed round only: a superset's last member, a pair's second side, a set's
  // last drop or burst (core restsAfterSet).
  if (set === undefined || !restsAfterSet(rows, setId)) return null
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  const grouped = blocks(rows, recordedOf(swaps, workoutId))
  const recorded = recordedOf(swaps, workoutId)
  const items = itemsForBlocks(routine, grouped, swapSourceOf(swaps), recorded)
  const at = grouped.findIndex((block) => block.some((row) => row.id === setId))
  const item = items[at] ?? null
  // The session's superset (planned or made in session): its members' items, longest rest wins.
  const group = groupOf(grouped[at] ?? [])
  const groupItems =
    group === null
      ? []
      : grouped.flatMap((block, i) =>
          groupOf(block) === group ? [items[i] ?? { restSeconds: null }] : [],
        )
  return startRest({
    workoutId,
    set,
    restSeconds: restSecondsFor(item, groupItems, undefined, trainingSettings(view).restSeconds),
    nowMs,
    closesRound: restsAfterSet(rows, setId),
  })
}

/**
 * Keeps the stored rest honest after a change: a rest whose set is gone or no longer done (Undo,
 * Mark not done, delete), or whose session is gone or finished, is cleared. Best effort.
 */
function settleRest(view: RowReader, store: SessionStore | undefined, workoutId: string): void {
  if (store === undefined) return
  try {
    const rest = store.rest(workoutId)
    if (rest === null) return
    const workout = view.read('workouts', workoutId)
    const set = view.read('sets', rest.setId)
    if (
      workout === undefined ||
      workout.endedAt != null ||
      set === undefined ||
      set.completedAt == null
    )
      store.clearRest(workoutId)
  } catch {
    // The rest is device-local and best effort; the logged sets are what count.
  }
}

// ---------------------------------------------------------------------------------------------
// Device-local state (S1 drafts, S2 Resume)

/** S1: back after this long, the editor that was open is closed; its draft stays. */
export const RETURN_CLOSES_EDITOR_MS = 5 * 60_000

export interface EditorValues {
  setId: string
  load: Load | null
  reps: number | null
  /** A picked RIR chip; left out or null when none. */
  rir?: number | null
}

/** Keep typed values as a draft (Save without logging): shown, never logged or synced. */
export function keepDraft(
  store: SessionStore,
  set: { id: string; workoutId: string },
  values: { load: Load | null; reps: number | null; rir?: number | null },
  nowMs: number,
): void {
  store.saveDraft({
    setId: set.id,
    workoutId: set.workoutId,
    load: values.load,
    reps: values.reps,
    rir: values.rir ?? null,
    notSaved: false,
    updatedAtMs: nowMs,
  })
}

/**
 * A draft typed after its set was logged corrects that log. An older one was typed for the open
 * set, which was then logged elsewhere, so it never stands in for what was logged. One that says
 * what was logged corrects nothing.
 */
function isCorrection(
  set: SetRowData | TrainingRow,
  draft: Pick<Draft, 'updatedAtMs' | 'load' | 'reps' | 'rir'> | null | undefined,
): boolean {
  const row = set as Readonly<Record<string, unknown>>
  if (typeof row.completedAt !== 'string' || draft == null) return false
  if (draft.updatedAtMs < Date.parse(row.completedAt)) return false
  const logged = row.load as Load | null | undefined
  return (
    draft.load?.value !== logged?.value ||
    draft.load?.unit !== logged?.unit ||
    draft.reps !== (row.reps ?? null) ||
    (draft.rir ?? null) !== (row.rir ?? null)
  )
}

/** The editor was closed on purpose, or its correction saved: a done set keeps no typed values. */
export function forgetCorrection(view: RowReader, store: SessionStore, setId: string): void {
  if (view.read('sets', setId)?.completedAt != null) store.clearDraft(setId)
}

/**
 * What leaving the app keeps from the open editor: typed values, or null when they are only the
 * planned (or logged) ones.
 */
export function editorValuesOf(
  set: SessionSet,
  entry: Omit<EditorValues, 'setId'>,
): EditorValues | null {
  const kept = set.done ? set.correction : set.draft
  const changed =
    entry.rir !== undefined ||
    JSON.stringify([entry.load, entry.reps]) !== JSON.stringify([set.load, set.reps])
  if (!changed && kept === null) return null
  // A draft cannot say "not touched", so for a logged set it holds the logged RIR instead: none
  // then means the owner cleared it.
  const untouched = set.done && entry.rir === undefined && set.rir !== null
  return { setId: set.id, ...entry, ...(untouched ? { rir: set.rir } : {}) }
}

/**
 * The set editor's identity: a swap, another machine or another load meaning starts it again, so
 * numbers for the old exercise are never logged on the new one. Other changes keep what is typed.
 */
export function editorKey(group: Pick<ExerciseGroup, 'exerciseId'>, set: SessionSet): string {
  return JSON.stringify([set.id, group.exerciseId, set.machine, set.basis])
}

/** Leaving the app: the open editor's values become a draft, with the UI state, in one write. */
export function backgroundSession(
  store: SessionStore,
  workoutId: string,
  editor: EditorValues | null,
  nowMs: number,
  view?: RowReader,
): void {
  store.transaction(() => {
    if (editor !== null) {
      const { setId, ...values } = editor
      // Another device may have logged the set since: an untouched RIR is then the logged one.
      const row = view?.read('sets', setId)
      const logged = row?.completedAt != null && typeof row.rir === 'number' ? row.rir : null
      const rir = values.rir === undefined ? logged : values.rir
      keepDraft(store, { id: setId, workoutId }, { ...values, rir }, nowMs)
    }
    store.setUi({ ...store.ui(workoutId), lastSeenMs: nowMs, keypadSetId: editor?.setId ?? null })
  })
}

/**
 * Coming back: the editor to reopen, or null. After RETURN_CLOSES_EDITOR_MS or more away it stays
 * closed (its draft is kept); the app never refocuses the keyboard on its own then.
 */
export function returnToSession(
  store: SessionStore,
  workoutId: string,
  nowMs: number,
  view?: RowReader,
): { keypadSetId: string | null } {
  const ui = store.ui(workoutId)
  if (ui.keypadSetId === null) return { keypadSetId: null }
  const away = ui.lastSeenMs === null ? 0 : nowMs - ui.lastSeenMs
  // Never reopen an editor for a set that is gone, or logged with no correction under way.
  const row = view?.read('sets', ui.keypadSetId)
  const stale =
    view !== undefined &&
    (row === undefined ||
      (row.completedAt != null && !isCorrection(row, store.draft(ui.keypadSetId))))
  if (stale || away >= RETURN_CLOSES_EDITOR_MS) {
    store.setUi({ ...ui, keypadSetId: null })
    return { keypadSetId: null }
  }
  return { keypadSetId: ui.keypadSetId }
}

/** The editor closed: forget it, so a relaunch does not reopen it. */
export function closeEditor(store: SessionStore, workoutId: string): void {
  const ui = store.ui(workoutId)
  if (ui.keypadSetId !== null) store.setUi({ ...ui, keypadSetId: null })
}

/** D2 Resume: lifts the freeze until the next idle gap across midnight; survives a relaunch. */
export function resumeSession(store: SessionStore, workoutId: string, nowMs: number): void {
  store.setUi({ ...store.ui(workoutId), resumedAtMs: nowMs })
}

// ---------------------------------------------------------------------------------------------
// Writing

interface Writer {
  startWorkout(args: Record<string, unknown> & { id: string }): void
  updateSet(id: string, patch: Record<string, unknown>): void
  logSet(row: object & { id: string }): void
  deleteSet(id: string): void
  updateWorkout(id: string, patch: Record<string, unknown>): void
  updateItem(id: string, patch: Record<string, unknown>): void
  deleteWorkout(id: string): void
}

/** Writes straight to the engine, recording nothing (rollback only). */
function rawWriter(engine: SyncEngine): Writer {
  // Contract v6: every set the app writes records how its load counts, taken at that moment from
  // the station it is at (step 3a: the station's convention wins), else from its exercise, so a
  // later catalogue, exercise or station edit never reinterprets it.
  const exerciseOf = (exerciseId: unknown) =>
    typeof exerciseId === 'string' ? lookupOf(engine.view())(exerciseId) : undefined
  const stationOf = (stationId: unknown) => {
    if (typeof stationId !== 'string') return null
    // History keeps an archived station, and it still says how its numbers were read.
    const station = stationRow.safeParse(engine.view().readArchived('stations', stationId))
    return station.success ? station.data : null
  }
  return {
    startWorkout: (args) => void engine.mutate('startWorkout', args),
    updateSet: (id, patch) => {
      let full = patch
      if (!('loadMeans' in patch) && ('exerciseId' in patch || 'stationId' in patch)) {
        const row = engine.view().read('sets', id)
        // A logged set is never rewritten: it keeps the meaning it was logged under.
        if (row?.completedAt == null) {
          const exerciseId = 'exerciseId' in patch ? patch.exerciseId : row?.exerciseId
          const stationId = 'stationId' in patch ? patch.stationId : row?.stationId
          full = withLoadMeans(patch, exerciseOf(exerciseId), stationOf(stationId))
        }
      }
      void engine.mutate('updateSet', { id, patch: full })
    },
    logSet: (row) => {
      const set = row as { exerciseId?: unknown; stationId?: unknown; loadMeans?: LoadMeans | null }
      void engine.mutate(
        'logSet',
        withLoadMeans(set, exerciseOf(set.exerciseId), stationOf(set.stationId)),
      )
    },
    deleteSet: (id) => void engine.mutate('deleteSet', { id }),
    updateWorkout: (id, patch) => void engine.mutate('updateWorkout', { id, patch }),
    updateItem: (id, patch) => void engine.mutate('updateRoutineItem', { id, patch }),
    deleteWorkout: (id) => void engine.mutate('deleteWorkout', { id }),
  }
}

/** Writes to the engine and records how to undo each write in `token`. */
function recordingWriter(engine: SyncEngine, token: UndoToken): Writer {
  const raw = rawWriter(engine)
  const view = () => engine.view()
  const pick = (row: TrainingRow | undefined, keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, row?.[key] ?? null]))
  return {
    startWorkout(args) {
      raw.startWorkout(args)
      token.ops.push({ kind: 'started', id: args.id })
    },
    updateSet(id, patch) {
      const before = pick(view().read('sets', id), Object.keys(patch))
      raw.updateSet(id, patch)
      token.ops.push({ kind: 'update', id, before })
    },
    logSet(row) {
      raw.logSet(row)
      token.ops.push({ kind: 'added', id: row.id })
    },
    deleteSet(id) {
      const row = setRow.parse(view().read('sets', id)) as SetRowData
      raw.deleteSet(id)
      token.ops.push({ kind: 'removed', row })
    },
    updateWorkout(id, patch) {
      const before = pick(view().read('workouts', id), Object.keys(patch))
      raw.updateWorkout(id, patch)
      token.ops.push({ kind: 'workout', id, before })
    },
    updateItem(id, patch) {
      const before = pick(view().read('routine_items', id), Object.keys(patch))
      raw.updateItem(id, patch)
      token.ops.push({ kind: 'item', id, before })
    },
    deleteWorkout: () => {
      throw new RangeError('deleteWorkout is not undoable')
    },
  }
}

/**
 * The writes that reverse `token`. Deleted sets come back with the same values under new ids (a
 * deleted id cannot be reused), and parentId links are remapped to the new ids. Returns the
 * old-to-new id of each set put back.
 */
function reverse(w: Writer, token: UndoToken, newId: () => string): Map<string, string> {
  const removed = token.ops
    .flatMap((op) => (op.kind === 'removed' ? [op.row] : []))
    .sort((a, b) => a.position - b.position)
  const ids = new Map<string, string>()
  // Parents (a per-side pair's left row) sort first, so a child can point at its new id.
  for (const row of removed) {
    const id = newId()
    ids.set(row.id, id)
    const parentId = row.parentId == null ? null : (ids.get(row.parentId) ?? row.parentId)
    w.logSet({ ...row, id, parentId } as SetRowData)
  }
  for (const op of [...token.ops].reverse()) {
    if (op.kind === 'update') w.updateSet(op.id, op.before)
    else if (op.kind === 'added') w.deleteSet(op.id)
    else if (op.kind === 'workout') w.updateWorkout(op.id, op.before)
    else if (op.kind === 'item') w.updateItem(op.id, op.before)
    else if (op.kind === 'started') w.deleteWorkout(op.id)
  }
  return ids
}

/**
 * Runs a sequence of writes, recording how to undo each. If any write throws, the ones already
 * made are reversed (best effort) and the action reports `failed`: it never half-happens.
 */
function transact(
  engine: SyncEngine,
  workoutId: string,
  body: (w: Writer) => void,
): { status: 'saved'; undo: UndoToken } | { status: 'failed'; error: unknown } {
  const token: UndoToken = { workoutId, ops: [] }
  try {
    body(recordingWriter(engine, token))
    return { status: 'saved', undo: token }
  } catch (error) {
    try {
      reverse(rawWriter(engine), token, newRowId)
    } catch {
      // The rollback failed too; the sync badge shows any write the server later refuses.
    }
    return { status: 'failed', error }
  }
}

/**
 * S19: the set an undo puts back to not done (undoing a log), so the List marker returns to it;
 * null for any other undo, which leaves the cursor rule in charge.
 */
export function undoneLogOf(token: UndoToken): string | null {
  for (const op of token.ops)
    if (op.kind === 'update' && 'completedAt' in op.before && op.before.completedAt === null)
      return op.id
  return null
}

/**
 * Undo one action: refused while frozen, and all-or-nothing like the action itself. S1: typed
 * values survive it. `editor` (the open editor's typed values) is kept as a draft, and drafts the
 * action cleared come back, each only on a set that is there and not done after the undo, or as
 * the correction it was; a set the undo removes keeps no draft.
 */
export function undo(
  engine: SyncEngine,
  token: UndoToken,
  deps: { newId: () => string },
  opts: WriteOpts & { editor?: EditorValues | null },
): Saved | Refusal | SetGone {
  // A row the undo would touch is gone (a finish and reopen, a sync, an agent): nothing to undo.
  const view = engine.view()
  const missing = token.ops.some((op) =>
    op.kind === 'update' || op.kind === 'added'
      ? view.read('sets', op.id) === undefined
      : op.kind === 'workout' || op.kind === 'started'
        ? view.read('workouts', op.id) === undefined
        : op.kind === 'item' && view.read('routine_items', op.id) === undefined,
  )
  if (missing) return GONE
  return guarded(engine, token.workoutId, opts, () => {
    const edited = opts.editor?.setId
    const editorOf = () => {
      if (edited === undefined) return undefined
      const groups = sessionView(engine.view(), token.workoutId)?.groups ?? []
      for (const group of groups) {
        const set = group.sets.find((other) => other.id === edited)
        if (set !== undefined) return editorKey(group, set)
      }
    }
    const before = editorOf()
    let ids = new Map<string, string>()
    const result = transact(engine, token.workoutId, (w) => {
      ids = reverse(w, token, deps.newId)
    })
    if (result.status === 'saved') {
      settleRest(engine.view(), opts.store, token.workoutId)
      settleSwaps(opts.store, token, ids)
      settleBlocks(opts.store, token.workoutId, ids)
      // Values typed for one exercise or machine never land on another (an undone swap or move).
      const editor = editorOf() === before ? opts.editor : null
      restoreDrafts(engine.view(), { ...opts, editor }, token, ids)
    }
    return result
  })
}

/**
 * C2 after an undo: an undone swap forgets its record; a set put back under a new id keeps the
 * record of the set it replaces; a set the undo removed has none.
 */
function settleSwaps(
  store: SessionStore | undefined,
  token: UndoToken,
  ids: ReadonlyMap<string, string>,
): void {
  if (store === undefined) return
  try {
    store.transaction(() => {
      store.clearSwaps([
        ...(token.swapped ?? []),
        ...token.ops.flatMap((op) => (op.kind === 'added' ? [op.id] : [])),
      ])
      for (const [before, after] of ids) {
        const from = store.swappedFrom(before)
        if (from !== null) store.recordSwap(token.workoutId, [after], from)
      }
    })
  } catch {
    // The record is device-local and best effort; without it the block maps by its exercise.
  }
}

/** After an undo: a set put back under a new id keeps the block and the load note of the old one. */
function settleBlocks(
  store: SessionStore | undefined,
  workoutId: string,
  ids: ReadonlyMap<string, string>,
  recorded: ReadonlyMap<string, string> = recordedOf(store, workoutId),
): void {
  if (store === undefined || ids.size === 0) return
  try {
    store.saveLoadNotes(
      workoutId,
      store.loadNotes(workoutId).flatMap((note) => {
        const setId = ids.get(note.setId)
        return setId === undefined ? [] : [{ ...note, setId }]
      }),
    )
    store.assignBlocks(
      workoutId,
      [...ids].flatMap(([before, after]) => {
        const block = recorded.get(before)
        return block === undefined ? [] : [[after, block] as const]
      }),
    )
  } catch {
    // Without the record, adjacent blocks of one exercise read as one (as on another device).
  }
}

/** After an undo: put back the cleared drafts and keep the open editor's values (S1). */
function restoreDrafts(
  view: RowReader,
  opts: WriteOpts & { editor?: EditorValues | null },
  token: UndoToken,
  ids: ReadonlyMap<string, string>,
): void {
  const store = opts.store
  if (store === undefined) return
  const open = (setId: string) => {
    const row = view.read('sets', setId)
    return row !== undefined && row.workoutId === token.workoutId && row.completedAt == null
  }
  try {
    store.transaction(() => {
      for (const op of token.ops) if (op.kind === 'added') store.clearDraft(op.id)
      for (const draft of token.drafts ?? []) {
        const setId = ids.get(draft.setId) ?? draft.setId
        const row = view.read('sets', setId)
        if (open(setId) || (row !== undefined && isCorrection(row, draft)))
          store.saveDraft({ ...draft, setId })
      }
      const editor = opts.editor ?? null
      if (editor !== null && open(editor.setId)) {
        const { setId, ...values } = editor
        keepDraft(store, { id: setId, workoutId: token.workoutId }, values, Date.parse(opts.now))
      }
    })
  } catch {
    // Drafts are device-local and best effort; the undo itself is written.
  }
}

/** Forgets the drafts of `setIds`, recording them on the action's token for Undo (S1). */
function clearDrafts(store: SessionStore, token: UndoToken, setIds: readonly string[]): void {
  const cleared = setIds.flatMap((id) => {
    const draft = store.draft(id)
    return draft === null ? [] : [draft]
  })
  store.transaction(() => {
    for (const id of setIds) store.clearDraft(id)
  })
  if (cleared.length > 0) token.drafts = [...(token.drafts ?? []), ...cleared]
}

/** D2 freeze check before any write of an open session. */
function guarded<T>(
  engine: SyncEngine,
  workoutId: string,
  opts: WriteOpts,
  run: () => T,
): T | { status: 'frozen' } {
  if (freezeOf(engine.view(), workoutId, opts) === 'frozen') return { status: 'frozen' }
  return run()
}

function readSet(engine: SyncEngine, setId: string): SetRowData | null {
  const row = engine.view().read('sets', setId)
  return row === undefined ? null : (setRow.parse(row) as SetRowData)
}

function assertNoOpenWorkout(engine: SyncEngine): void {
  if (activeWorkoutId(engine.view()) !== null) throw new RangeError('a workout is already open')
}

/** Throws the write error after rolling back, so a failed start leaves no half-started workout. */
function started(result: ReturnType<typeof transact>, workoutId: string): string {
  if (result.status === 'failed') throw result.error
  return workoutId
}

/** The one wording for a start that did not happen, wherever it was asked for. */
export const START_FAILED = {
  open: 'Finish or discard the open workout first.',
  failed: 'Could not start the session. Try again.',
} as const

export type StartOutcome =
  | { status: 'started' }
  | { status: keyof typeof START_FAILED; message: string }

/**
 * Runs a start (from a routine, empty, or a Today chip) and turns a throw into its real reason:
 * an open workout, or anything else (a missing routine, a storage failure).
 */
export function tryStart(engine: SyncEngine, start: () => unknown): StartOutcome {
  try {
    start()
    return { status: 'started' }
  } catch {
    const status = activeWorkoutId(engine.view()) !== null ? 'open' : 'failed'
    return { status, message: START_FAILED[status] }
  }
}

export function startFromRoutine(
  engine: SyncEngine,
  routineId: string,
  deps: { now: () => string; newId: () => string; store?: SessionStore },
): string {
  assertNoOpenWorkout(engine)
  const view = engine.view()
  const stored = routineOf(view, routineId)
  if (stored === null) throw new RangeError(`no routine ${routineId}`)
  // C1: a deleted station still labels history, but a new session never links it (the store
  // refuses new links to an archived station), so its sets start without one. Step 3b: routines
  // are gym-agnostic, so a station at another gym than the one you are at is not linked either;
  // the block starts without a station and "Change station" offers this gym's.
  const routine = { ...stored, items: itemsHere(view, stored.items) }
  const startedAt = deps.now()
  const plan = planSession(routine, lookupOf(view), workoutsOf(view), plannedMeans(view), startedAt)
  const workoutId = deps.newId()
  const writes = startSessionMutations(routine, plan, {
    workoutId,
    startedAt,
    newId: deps.newId,
  })
  const result = transact(engine, workoutId, (w) => {
    for (const { name, args } of writes) {
      const row = args as Record<string, unknown> & { id: string }
      if (name === 'startWorkout') w.startWorkout(row)
      else w.logSet(row)
    }
  })
  if (result.status === 'saved') {
    // Each routine item's sets form one block, even beside an item of the same exercise.
    const rows = writes.flatMap(({ name, args }) =>
      name === 'logSet' ? [args as { id: string }] : [],
    )
    const items: { id: string }[][] = []
    for (const { sets } of plan) items.push(rows.slice(items.flat().length).slice(0, sets.length))
    recordBlocks(deps.store, workoutId, items)
    recordLoadNotes(deps.store, workoutId, plan, items)
  }
  return started(result, workoutId)
}

/** A session with no routine: exercises are added as you go. */
export function startEmpty(
  engine: SyncEngine,
  deps: { now: () => string; newId: () => string },
): string {
  assertNoOpenWorkout(engine)
  const id = deps.newId()
  const result = transact(engine, id, (w) =>
    w.startWorkout({
      id,
      routineId: null,
      startedAt: deps.now(),
      endedAt: null,
      name: null,
      note: null,
    }),
  )
  return started(result, id)
}

/**
 * What a log writes. `rir` is optional (S9): left out, the stored value is untouched; a number
 * (0 included) writes it; null clears it. It is ignored where RIR does not apply (rirApplies).
 */
export type Entry =
  | 'as_prescribed'
  | { load: Load | null; reps: number | null; rir?: number | null }

/** S9: RIR is entered on working sets only, and on a per-side pair only on the second side. */
export function rirApplies(set: { kind: SetKind; side?: 'left' | 'right' | null }): boolean {
  return set.kind === 'working' && set.side !== 'left'
}

type Patch = { id: string; patch: { load?: Load; reps?: number } }

/** Patches for the same row are merged, later lists winning per field. */
function mergePatches(...lists: Patch[][]): Patch[] {
  const byId = new Map<string, Patch['patch']>()
  for (const list of lists)
    for (const { id, patch } of list) byId.set(id, { ...byId.get(id), ...patch })
  return [...byId].map(([id, patch]) => ({ id, patch }))
}

/** S16: a changed load carries to later undone sets still holding the old load (core). */
function carried(rows: readonly SetRowData[], changed: SetRowData, previous: Load | null): Patch[] {
  // A null previous load is fill-forward's job; carry only moves a value that was inherited.
  if (previous === null || changed.load === null) return []
  return carryForwardPatches(rows, changed, previous).flatMap(({ id, load }) =>
    load === null ? [] : [{ id, patch: { load } }],
  )
}

const sameLoad = (a: Load | null, b: Load | null) =>
  a === null || b === null ? a === b : a.unit === b.unit && a.value === b.value

/**
 * S13, S14, S16: a main set's undone drops and bursts follow a change of its load. A child that
 * is empty (planned without history) or still holds the value derived from the main set's old
 * load is re-derived from the new one: a burst repeats the main load, a drop is planned lighter
 * than the row before it. A child the user changed by hand (and a drop planned from it) is left
 * alone. `changes` are the new loads of main sets; `rows` still hold the old ones.
 */
function childLoadPatches(
  view: RowReader,
  rows: readonly SetRowData[],
  changes: readonly { id: string; patch: { load?: Load } }[],
  swaps?: SwapSources,
): { id: string; patch: { load: Load } }[] {
  const out: { id: string; patch: { load: Load } }[] = []
  for (const { id, patch } of changes) {
    const next = patch.load
    const main = rows.find((row) => row.id === id)
    if (next === undefined || main === undefined || main.kind !== 'working') continue
    const derive = (child: SetRowData, mainLoad: Load | null, before: Load | null) => {
      if (child.kind === 'burst') return mainLoad
      if (before === null) return null
      return (
        planDrops(
          { load: before, reps: null },
          dropPlan(view, rows, main, swaps),
          stepFor(view, rows, main, before.unit, swaps),
        )[0]?.load ?? null
      )
    }
    let oldBefore: Load | null = main.load
    let newBefore: Load | null = next
    for (const child of rows.filter((row) => row.parentId === id)) {
      if (child.kind !== 'drop' && child.kind !== 'burst') continue
      const expected = derive(child, main.load, oldBefore)
      const value = derive(child, next, newBefore)
      let load = child.load
      const inherited = load === null || (expected !== null && sameLoad(load, expected))
      if (child.completedAt === null && inherited && value !== null && !sameLoad(load, value)) {
        load = value
        out.push({ id: child.id, patch: { load } })
      }
      oldBefore = child.load
      newBefore = load
    }
  }
  return out
}

/** The block's routine item, if the session came from a routine (C2: kept across a swap). */
function itemOfRow(
  view: RowReader,
  rows: readonly SetRowData[],
  row: SetRowData,
  swaps?: SwapSources,
) {
  const workout = view.read('workouts', row.workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  const grouped = blocks(rows, recordedOf(swaps, row.workoutId))
  const at = grouped.findIndex((block) => block.some((r) => r.id === row.id))
  const recorded = recordedOf(swaps, row.workoutId)
  return itemsForBlocks(routine, grouped, swapSourceOf(swaps), recorded)[at] ?? null
}

/** One drop at the item's planned percent, else the register default (`drop-defaults`). */
function dropPlan(
  view: RowReader,
  rows: readonly SetRowData[],
  main: SetRowData,
  swaps?: SwapSources,
) {
  const planned = itemOfRow(view, rows, main, swaps)?.intensifier
  const percent =
    planned?.kind === 'drop' ? planned.percent : ruleValue('drop-defaults', 'dropPercent')
  return { kind: 'drop' as const, count: 1, percent }
}

/** The load step: the item's progression step, else the exercise default (S7, S16). */
function stepFor(
  view: RowReader,
  rows: readonly SetRowData[],
  row: SetRowData,
  unit: 'kg' | 'lb',
  swaps?: SwapSources,
): Load {
  const progression = itemOfRow(view, rows, row, swaps)?.progression
  if (progression !== undefined && 'step' in progression) return progression.step
  return defaultStep(lookupOf(view)(row.exerciseId) ?? { primary: [] }, unit)
}

export type CompleteResult =
  /** `rest` is the rest this log started (S4), null when it started none. */
  | { status: 'logged'; undo: UndoToken; rest: Rest | null }
  /** Plausibility flags: ask, then call again with `confirmed: true`. */
  | { status: 'confirm'; flags: PlausibilityFlag[] }
  /** A second tap on a done set: nothing written. */
  | { status: 'already_done' }
  /** Nothing is ever completed with an unknown load or blank reps: open the editor. */
  | { status: 'blocked'; missing: 'load' | 'reps' }
  | SetGone
  | Refusal

/**
 * Log a set. `as_prescribed` logs what the row shows: its draft when it has one (S1), else its
 * planned values. Logging clears the draft; a failed write keeps the values as a "not saved"
 * draft for Retry.
 */
export function completeSet(
  engine: SyncEngine,
  setId: string,
  entry: Entry,
  opts: WriteOpts & { confirmed: boolean },
): CompleteResult {
  const set = readSet(engine, setId)
  if (set === null) return GONE
  if (set.completedAt !== null) return { status: 'already_done' }
  return guarded(engine, set.workoutId, opts, (): CompleteResult => {
    const view = engine.view()
    const draft = opts.store?.draft(setId) ?? null
    const values =
      entry !== 'as_prescribed'
        ? { load: entry.load, reps: entry.reps }
        : draft !== null
          ? { load: draft.load, reps: draft.reps }
          : { load: set.load, reps: set.reps }
    // RIR is observed effort only (S9, S10): written when picked (or held in the draft), never
    // inferred from the routine's target.
    const picked =
      entry !== 'as_prescribed' ? entry.rir : draft?.rir != null ? draft.rir : undefined
    const rir = picked !== undefined && rirApplies(set) ? picked : undefined
    const exercise = lookupOf(view)(set.exerciseId)
    const missing = completeBlocker(values, { loadKind: exercise?.loadKind ?? 'external' })
    if (missing !== null) return { status: 'blocked', missing }
    // S17: both sides share the load; the second side logs at the side already logged.
    const rowsBefore = setRowsOf(view, set.workoutId)
    const partner = partnerOf(rowsBefore, set)
    if (partner?.completedAt != null) values.load = partner.load
    // Warm-ups never count toward plausibility (S8): a ramp step is meant to be light.
    if (!opts.confirmed && set.kind === 'working') {
      // Step 3e: judged against this machine and load meaning only.
      const flags = checkSet(
        {
          exerciseId: set.exerciseId,
          ...values,
          stationId: set.stationId ?? null,
          loadMeans: set.loadMeans ?? null,
        },
        {
          prescribed: { load: set.load, reps: set.reps },
          workouts: workoutsOf(view),
          exercise,
        },
      )
      if (flags.length > 0) return { status: 'confirm', flags }
    }
    const completed: SetRowData = { ...set, ...values, completedAt: opts.now }
    const rows = rowsBefore
    const patches = mergePatches(
      fillForwardPatches(rows, completed),
      carried(rows, completed, set.load),
      // The open side of the pair takes the shared load, wherever it sits.
      partner !== undefined && partner.completedAt === null && values.load !== null
        ? [{ id: partner.id, patch: { load: values.load } }]
        : [],
    )
    patches.push(
      ...childLoadPatches(
        view,
        rows,
        [
          ...(values.load === null ? [] : [{ id: setId, patch: { load: values.load } }]),
          ...patches,
        ],
        opts.store,
      ),
    )
    const result = transact(engine, set.workoutId, (w) => {
      w.updateSet(setId, {
        load: values.load,
        reps: values.reps,
        ...(rir === undefined ? {} : { rir }),
        completedAt: opts.now,
      })
      for (const { id, patch } of patches) w.updateSet(id, patch)
    })
    const store = opts.store
    let rest: Rest | null = null
    if (store) {
      try {
        if (result.status === 'saved') {
          clearDrafts(store, result.undo, [setId])
          rest = restAfterLog(engine.view(), set.workoutId, setId, Date.parse(opts.now), store)
          const previous = store.rest(set.workoutId)
          if (rest !== null) store.saveRest(rest)
          else if (previous !== null && isOver(previous, Date.parse(opts.now)))
            store.clearRest(set.workoutId)
        } else
          store.saveDraft({
            setId,
            workoutId: set.workoutId,
            ...values,
            rir: rir ?? null,
            notSaved: true,
            updatedAtMs: Date.parse(opts.now),
          })
      } catch {
        // The draft store is best effort; the synced row is what counts.
      }
    }
    return result.status === 'saved' ? { status: 'logged', undo: result.undo, rest } : result
  })
}

export interface SetEdit {
  load?: Load | null
  reps?: number | null
  /** S9: a number writes it, null clears it; ignored where RIR does not apply. */
  rir?: number | null
  /** Only `false`: mark a done set not done. Completing goes through completeSet. */
  done?: false
}

/**
 * Edit any set, during the session or after it (S3); a finished workout is never frozen. A load
 * change carries to later sets still holding the old load (S16). While a per-side pair is
 * half-done, a locked load or reps is refused as `locked` (S17).
 */
export function editSet(
  engine: SyncEngine,
  setId: string,
  edit: SetEdit,
  opts: WriteOpts,
): Saved | Refusal | SetGone | { status: 'locked' } {
  const set = readSet(engine, setId)
  if (set === null) return GONE
  const rows = setRowsOf(engine.view(), set.workoutId)
  const lock = sideLock(rows, set)
  const changes = (a: Load | null, b: Load | null) => !sameLoad(a, b)
  if (
    (edit.load !== undefined && lock.load && changes(edit.load, set.load)) ||
    (edit.reps !== undefined && lock.reps && edit.reps !== set.reps)
  )
    return { status: 'locked' }
  const patch: Record<string, unknown> = {}
  if (edit.load !== undefined) patch.load = edit.load
  if (edit.reps !== undefined) patch.reps = edit.reps
  if (edit.rir !== undefined && rirApplies(set)) patch.rir = edit.rir
  if (edit.done === false) patch.completedAt = null
  if (Object.keys(patch).length === 0)
    return { status: 'saved', undo: { workoutId: set.workoutId, ops: [] } }
  const loadChange = edit.load !== undefined && changes(edit.load, set.load) ? edit.load : undefined
  const carriedLoads =
    loadChange === undefined ? [] : carried(rows, { ...set, load: loadChange }, set.load)
  const carry = [
    ...carriedLoads,
    ...(loadChange == null
      ? []
      : childLoadPatches(
          engine.view(),
          rows,
          [{ id: setId, patch: { load: loadChange } }, ...carriedLoads],
          opts.store,
        )),
  ]
  return guarded(engine, set.workoutId, opts, () => {
    const result = transact(engine, set.workoutId, (w) => {
      w.updateSet(setId, patch)
      for (const { id, patch: p } of carry) w.updateSet(id, p)
    })
    if (result.status === 'saved') {
      settleRest(engine.view(), opts.store, set.workoutId)
      try {
        if (set.completedAt !== null) opts.store?.clearDraft(setId)
      } catch {
        // The correction is saved; a leftover copy of it is only a convenience.
      }
    }
    return result
  })
}

/** The rows of the block holding `setId`. */
function blockOf(
  rows: readonly SetRowData[],
  setId: string,
  recorded: ReadonlyMap<string, string>,
): SetRowData[] {
  return blocks(rows, recorded).find((block) => block.some((row) => row.id === setId)) ?? []
}

/** Insert rows after `afterId` (null: at the start), renumbering positions to stay contiguous. */
function insertRows(
  w: Writer,
  rows: readonly SetRowData[],
  afterId: string | null,
  make: (positions: number[]) => SetRowData[],
  count: number,
): void {
  const { positions, patches } = insertPositions(rows, afterId, count)
  for (const patch of [...patches].reverse()) w.updateSet(patch.id, { position: patch.position })
  for (const row of make(positions)) w.logSet(row)
}

function newSetRows(
  template: {
    workoutId: string
    exerciseId: string
    load: Load | null
    reps: number | null
    /** The block's superset group, so a new row never splits a superset. */
    group?: string | null
    /** The block's station, so a set added mid-session stays at the same machine. */
    stationId?: string | null
  },
  perSide: boolean,
  positions: number[],
  newId: () => string,
  kind: 'working' | 'warmup' = 'working',
): SetRowData[] {
  const base = {
    workoutId: template.workoutId,
    exerciseId: template.exerciseId,
    kind,
    load: template.load,
    reps: template.reps,
    rir: null,
    completedAt: null,
    group: template.group ?? null,
    stationId: template.stationId ?? null,
  }
  const first = newId()
  if (!perSide)
    return [{ ...base, id: first, position: positions[0] ?? 0, parentId: null, side: null }]
  return [
    { ...base, id: first, position: positions[0] ?? 0, parentId: null, side: 'left' },
    { ...base, id: newId(), position: positions[1] ?? 1, parentId: first, side: 'right' },
  ]
}

/** Add a set to the block holding `setId`: a copy of its last set's load and reps, not done. */
export function addSet(
  engine: SyncEngine,
  setId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal | SetGone {
  const set = readSet(engine, setId)
  if (set === null) return GONE
  return guarded(engine, set.workoutId, opts, () => {
    const rows = setRowsOf(engine.view(), set.workoutId)
    const block = blockOf(rows, setId, recordedOf(opts.store, set.workoutId))
    const last = block[block.length - 1] as SetRowData
    // A copy of the last set itself: a pair's left row, never a drop or burst under it.
    const heads = block.filter((row) => row.parentId == null)
    const template = heads.findLast((row) => row.kind !== 'warmup') ?? heads.at(-1) ?? last
    const perSide = template.side != null
    return transact(engine, set.workoutId, (w) =>
      insertRows(
        w,
        rows,
        last.id,
        (positions) =>
          newSetRows({ ...template, group: groupOf(block) }, perSide, positions, deps.newId),
        perSide ? 2 : 1,
      ),
    )
  })
}

/**
 * S13 "+ Drop" and S14 "+ Burst": one more row under a working set (or under the set of the drop
 * or burst given), after its last child, not done. A drop is planned lighter than the row before
 * it (the item's percent, else the register's) with the main set's reps; a burst repeats the last
 * load at half the previous reps, at least 1. A per-side pair takes neither: `refused`.
 */
function addChild(
  kind: 'drop' | 'burst',
  engine: SyncEngine,
  setId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal | SetGone | { status: 'refused' } {
  const set = readSet(engine, setId)
  const main =
    set !== null && set.kind === kind && set.parentId != null ? readSet(engine, set.parentId) : set
  if (main === null) return GONE
  if (main.kind !== 'working' || main.side != null) return { status: 'refused' }
  return guarded(engine, main.workoutId, opts, (): Saved | Refusal => {
    const view = engine.view()
    const rows = setRowsOf(view, main.workoutId)
    const children = rows.filter((row) => row.parentId === main.id)
    const previous = children.filter((row) => row.kind === kind).at(-1) ?? main
    const values =
      kind === 'drop'
        ? (planDrops(
            { load: previous.load, reps: main.reps },
            dropPlan(view, rows, main, opts.store),
            stepFor(view, rows, main, previous.load?.unit ?? 'kg', opts.store),
          )[0] ?? { load: null, reps: main.reps })
        : { load: previous.load, reps: nextBurstReps(previous.reps ?? 1) }
    const afterId = (children.at(-1) ?? main).id
    return transact(engine, main.workoutId, (w) =>
      insertRows(
        w,
        rows,
        afterId,
        ([position]) => [
          {
            id: deps.newId(),
            workoutId: main.workoutId,
            position: position ?? 0,
            exerciseId: main.exerciseId,
            kind,
            load: values.load,
            reps: values.reps,
            rir: null,
            completedAt: null,
            parentId: main.id,
            side: null,
            group: main.group ?? null,
            stationId: main.stationId ?? null,
          },
        ],
        1,
      ),
    )
  })
}

export const addDrop = (
  engine: SyncEngine,
  setId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
) => addChild('drop', engine, setId, deps, opts)

export const addBurst = (
  engine: SyncEngine,
  setId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
) => addChild('burst', engine, setId, deps, opts)

/** Delete rows, children first, then forget their drafts. */
function deleteRows(
  engine: SyncEngine,
  workoutId: string,
  rows: readonly SetRowData[],
  opts: WriteOpts,
  after?: (w: Writer) => void,
): Saved | { status: 'failed'; error: unknown } {
  const result = transact(engine, workoutId, (w) => {
    for (const row of [...rows].reverse()) w.deleteSet(row.id)
    after?.(w)
  })
  if (result.status === 'saved' && opts.store) {
    const store = opts.store
    try {
      clearDrafts(
        store,
        result.undo,
        rows.map((row) => row.id),
      )
    } catch {
      // A stale draft for a deleted set is never shown.
    }
    settleRest(engine.view(), store, workoutId)
  }
  return result
}

/** Delete a set. An exercise keeps its last set unless the whole exercise is removed (S3). */
export function deleteSet(
  engine: SyncEngine,
  setId: string,
  opts: WriteOpts,
): Saved | { status: 'last_set' } | Refusal | SetGone {
  const set = readSet(engine, setId)
  if (set === null) return GONE
  const rows = setRowsOf(engine.view(), set.workoutId)
  const target = set.side === 'right' && set.parentId != null ? set.parentId : setId
  const doomed = rows.filter((row) => row.id === target || row.parentId === target)
  const block = blockOf(rows, setId, recordedOf(opts.store, set.workoutId))
  if (block.every((row) => doomed.includes(row))) return { status: 'last_set' }
  return guarded(engine, set.workoutId, opts, () => deleteRows(engine, set.workoutId, doomed, opts))
}

/** Remove the block holding `setId`, logged sets included, and its drafts; Undo brings it back. */
export function removeExercise(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  opts: WriteOpts,
): Saved | Refusal {
  const recorded = recordedOf(opts.store, workoutId)
  return guarded(engine, workoutId, opts, () =>
    deleteRows(
      engine,
      workoutId,
      blockOf(setRowsOf(engine.view(), workoutId), setId, recorded),
      opts,
      // S12: a superset left with one member dissolves; Undo restores the link.
      (w) => regroup(engine, w, workoutId, recorded),
    ),
  )
}

/** A block plus its superset group (a superset is the run of blocks sharing a group). */
function units(
  rows: readonly SetRowData[],
  recorded: ReadonlyMap<string, string>,
): { id: string; exerciseId: string; group: string | null; rows: SetRowData[] }[] {
  return blocks(rows, recorded).map((block) => ({
    id: (block[0] as SetRowData).id,
    exerciseId: (block[0] as SetRowData).exerciseId,
    group: groupOf(block),
    rows: block,
  }))
}

/**
 * S12 group rules after a change: a superset with fewer than two member exercises dissolves and
 * each one's blocks are pulled together at its first (core normalizeGroups). Writes only what
 * changed: a row's group, and positions when the order changed.
 */
function regroup(
  engine: SyncEngine,
  w: Writer,
  workoutId: string,
  recorded: ReadonlyMap<string, string>,
): void {
  const entries = units(setRowsOf(engine.view(), workoutId), recorded)
  const normal = normalizeGroups(entries)
  const reordered = normal.some((entry, i) => entry.id !== entries[i]?.id)
  normal
    .flatMap((entry) => entry.rows.map((row) => ({ row, group: entry.group })))
    .forEach(({ row, group }, position) => {
      const patch: Record<string, unknown> = {}
      if ((row.group ?? null) !== group) patch.group = group
      if (reordered && row.position !== position) patch.position = position
      if (Object.keys(patch).length > 0) w.updateSet(row.id, patch)
    })
}

/** S12 "superset with next": links this exercise (or its superset) with the next exercise. */
export function supersetWithNext(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal | { status: 'refused' } {
  return guarded(engine, workoutId, opts, (): Saved | Refusal | { status: 'refused' } => {
    const recorded = recordedOf(opts.store, workoutId)
    const entries = units(setRowsOf(engine.view(), workoutId), recorded)
    const at = entries.findIndex((entry) => entry.rows.some((row) => row.id === setId))
    const self = entries[at]
    if (self === undefined) throw new RangeError(`no set ${setId}`)
    let end = at + 1
    while (self.group !== null && entries[end]?.group === self.group) end += 1
    const next = entries[end]
    if (next === undefined) return { status: 'refused' }
    const group = self.group ?? next.group ?? deps.newId()
    const joining = [
      self,
      ...entries.filter((e) => e === next || (next.group !== null && e.group === next.group)),
    ]
    return transact(engine, workoutId, (w) => {
      for (const entry of joining)
        for (const row of entry.rows) if (row.group !== group) w.updateSet(row.id, { group })
      regroup(engine, w, workoutId, recorded)
    })
  })
}

/** S12: take this exercise out of its superset; the rest stay together, or dissolve. */
export function leaveSuperset(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () => {
    const recorded = recordedOf(opts.store, workoutId)
    const block = blockOf(setRowsOf(engine.view(), workoutId), setId, recorded)
    return transact(engine, workoutId, (w) => {
      for (const row of block) if (row.group != null) w.updateSet(row.id, { group: null })
      regroup(engine, w, workoutId, recorded)
    })
  })
}

export type MoveResult =
  | { status: 'moved'; undo: UndoToken; name: string; position: number }
  /** Already first (up) or last (down). */
  | { status: 'refused' }
  | Refusal

/**
 * S3: move the exercise holding `setId` up or down one place. A superset moves as a whole, and a
 * single exercise jumps a whole superset (core's moveWithGroups). With `within`, a superset
 * member swaps with its neighbour inside the superset instead (S12), refused at its edge. `position` is the 1-based place
 * it lands at, for the announcement.
 */
export function moveExercise(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  direction: 'up' | 'down',
  opts: WriteOpts,
  within = false,
): MoveResult {
  return guarded(engine, workoutId, opts, (): MoveResult => {
    const view = engine.view()
    const rows = setRowsOf(view, workoutId)
    const entries = units(rows, recordedOf(opts.store, workoutId))
    const moving = entries.find((entry) => entry.rows.some((row) => row.id === setId))
    if (moving === undefined) throw new RangeError(`no set ${setId}`)
    const delta = direction === 'up' ? -1 : 1
    const at = entries.indexOf(moving)
    const neighbour = entries[at + delta]
    // S12: moving a member moves its whole superset; `within` reorders it inside its superset.
    if (within && (moving.group === null || neighbour?.group !== moving.group))
      return { status: 'refused' }
    const moved =
      within && neighbour !== undefined
        ? entries.map((entry, i) => (i === at ? neighbour : i === at + delta ? moving : entry))
        : moveWithGroups(entries, moving.id, delta)
    if (moved.every((entry, i) => entry.id === entries[i]?.id)) return { status: 'refused' }
    const ordered = moved.flatMap((entry) => entry.rows)
    const result = transact(engine, workoutId, (w) => {
      ordered.forEach((row, position) => {
        if (row.position !== position) w.updateSet(row.id, { position })
      })
    })
    if (result.status === 'failed') return result
    // The landing place counts a superset as one place.
    let place = 0
    let previous: string | null = null
    for (const entry of moved) {
      if (entry.group === null || entry.group !== previous) place += 1
      previous = entry.group
      if (entry.id === moving.id) break
    }
    const name = lookupOf(view)(moving.rows[0]?.exerciseId ?? '')?.name ?? 'Exercise'
    return { status: 'moved', undo: result.undo, name, position: place }
  })
}

/** An item's planned sets from history (planItem), placed in its routine. */
function itemPlan(
  item: RoutineItem,
  exercise: Exercise,
  view: RowReader,
  routineId: string,
  now: string | undefined,
): PlannedExercise {
  const routine = routineOf(view, routineId)
  return planItem(item, exercise, workoutsOf(view), {
    ...(routine === null ? { routineId } : routineSlot(routine, item.id)),
    loadMeans: plannedMeans(view)(item),
    ...(now !== undefined && { now }),
  })
}

/** Rows for an item's planned sets, with per-side parents linked. */
function plannedRows(
  plan: PlannedExercise,
  workoutId: string,
  positions: number[],
  newId: () => string,
): SetRowData[] {
  const ids: string[] = []
  return plan.sets.map((set, i) => {
    const id = newId()
    ids.push(id)
    return {
      id,
      workoutId,
      position: positions[i] ?? i,
      exerciseId: set.exerciseId,
      kind: set.kind,
      load: set.load,
      reps: set.reps,
      rir: null,
      completedAt: null,
      parentId: set.parentIndex === null ? null : (ids[set.parentIndex] ?? null),
      side: set.side,
      // Added mid-session it stands alone; it never joins a superset by accident.
      group: null,
      // The station its loads were planned for (step 3e), as at session start.
      stationId: plan.item.stationId ?? null,
    }
  })
}

/**
 * Add an exercise mid-session after the block of the current set (its superset group when it has
 * one), or at the end when all done. From a routine item (`itemId`, see missingItems) its sets are
 * planned from history with core's planItem; otherwise it gets one empty set (a left and right row
 * for a per-side exercise).
 */
export function addExercise(
  engine: SyncEngine,
  workoutId: string,
  exerciseId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
  itemId?: string,
): Saved | Refusal {
  /** The added sets are a block of their own, even right after the same exercise. */
  const added = (result: ReturnType<typeof transact>, plan?: PlannedExercise) => {
    if (result.status === 'saved') {
      const ids = result.undo.ops.flatMap((op) => (op.kind === 'added' ? [{ id: op.id }] : []))
      recordBlocks(opts.store, workoutId, [ids])
      if (plan) recordLoadNotes(opts.store, workoutId, [plan], [ids])
    }
    return result
  }
  return guarded(engine, workoutId, opts, () => {
    const view = engine.view()
    const rows = setRowsOf(view, workoutId)
    const current = undoneSets(rows)[0]
    let afterId = rows[rows.length - 1]?.id ?? null
    if (current !== undefined) {
      const block = blockOf(rows, current.id, recordedOf(opts.store, workoutId))
      const index = rows.indexOf(block[block.length - 1] ?? current)
      let end = index
      while (
        current.group != null &&
        end + 1 < rows.length &&
        (rows[end + 1] as SetRowData).group === current.group
      )
        end += 1
      afterId = rows[end]?.id ?? afterId
    }
    const exercise = lookupOf(view)(exerciseId)
    const workout = view.read('workouts', workoutId)
    const routineId = typeof workout?.routineId === 'string' ? workout.routineId : null
    // The item as a session here uses it: its station only when that station is at this gym.
    const item =
      itemId === undefined || routineId === null
        ? undefined
        : itemsHere(view, routineOf(view, routineId)?.items ?? []).find((i) => i.id === itemId)
    if (item !== undefined && exercise !== undefined && routineId !== null) {
      // Planned once, with history, so the positions match the rows (a triple can add a set).
      const plan = itemPlan(item, exercise, view, routineId, String(workout?.startedAt))
      return added(
        transact(engine, workoutId, (w) =>
          insertRows(
            w,
            rows,
            afterId,
            (positions) => plannedRows(plan, workoutId, positions, deps.newId),
            plan.sets.length,
          ),
        ),
        plan,
      )
    }
    const perSide = exercise?.perSide === true
    const template = { workoutId, exerciseId, load: null, reps: null }
    return added(
      transact(engine, workoutId, (w) =>
        insertRows(
          w,
          rows,
          afterId,
          (positions) => newSetRows(template, perSide, positions, deps.newId),
          perSide ? 2 : 1,
        ),
      ),
    )
  })
}

/**
 * S7: the warm-up ramp to offer on the block whose key is `blockKey`, or null (core's
 * warmupPromptFor decides: first exercise for its muscle group, external load above the bar, no
 * warm-up yet, nothing done). The bar is the settings bar (D4) when set; a draft load on the first
 * working set wins over the row. A superset member is offered its own ramp (S12): the warm-ups
 * carry the group and come before the rounds.
 */
export function warmupPrompt(
  view: RowReader,
  workoutId: string,
  blockKey: string,
  drafts: readonly Draft[] = [],
  swaps?: SwapSources,
): WarmupSet[] | null {
  const rows = setRowsOf(view, workoutId)
  const grouped = blocks(rows, recordedOf(swaps, workoutId))
  const index = grouped.findIndex((block) => block[0]?.id === blockKey)
  const block = grouped[index]
  const first = block?.[0]
  if (block === undefined || first === undefined) return null
  // A repeated exercise is warmed up once, on its first block.
  if (grouped.slice(0, index).some((other) => other[0]?.exerciseId === first.exerciseId))
    return null
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  const recorded = recordedOf(swaps, workoutId)
  const item = itemsForBlocks(routine, grouped, swapSourceOf(swaps), recorded)[index] ?? null
  const itemStep = item !== null && 'step' in item.progression ? item.progression.step : null
  const draftLoads = new Map(drafts.map((draft) => [draft.setId, draft.load]))
  return warmupPromptFor(
    rows,
    first.exerciseId,
    lookupOf(view),
    draftLoads,
    itemStep,
    undefined,
    trainingSettings(view).bar,
  )
}

/**
 * S7 Add warm-ups: inserts the offered ramp as undone warm-up rows before the block's first
 * working set (a left and right row each for a per-side exercise). `none` when nothing is offered.
 */
export function addWarmups(
  engine: SyncEngine,
  workoutId: string,
  blockKey: string,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal | { status: 'none' } {
  return guarded(engine, workoutId, opts, (): Saved | Refusal | { status: 'none' } => {
    const view = engine.view()
    const ramp = warmupPrompt(
      view,
      workoutId,
      blockKey,
      opts.store?.draftsFor(workoutId) ?? [],
      opts.store,
    )
    if (ramp === null) return { status: 'none' }
    const rows = setRowsOf(view, workoutId)
    const block = blockOf(rows, blockKey, recordedOf(opts.store, workoutId))
    const firstWorking = block.find((row) => row.kind === 'working') ?? block[0]
    if (firstWorking === undefined) return { status: 'none' }
    const at = rows.indexOf(firstWorking)
    const afterId = at > 0 ? (rows[at - 1]?.id ?? null) : null
    const perSide = lookupOf(view)(firstWorking.exerciseId)?.perSide === true
    const per = perSide ? 2 : 1
    return transact(engine, workoutId, (w) =>
      insertRows(
        w,
        rows,
        afterId,
        (positions) =>
          ramp.flatMap((step, i) =>
            newSetRows(
              {
                workoutId,
                exerciseId: firstWorking.exerciseId,
                load: step.load,
                reps: step.reps,
                group: groupOf(block),
                stationId: firstWorking.stationId ?? null,
              },
              perSide,
              positions.slice(i * per, (i + 1) * per),
              deps.newId,
              'warmup',
            ),
          ),
        ramp.length * per,
      ),
    )
  })
}

const noteOrNull = (text: string): string | null => (text.trim() === '' ? null : text.trim())

/** The session note (workout.note); blank is stored as null. */
export function setSessionNote(
  engine: SyncEngine,
  workoutId: string,
  text: string,
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () =>
    transact(engine, workoutId, (w) => w.updateWorkout(workoutId, { note: noteOrNull(text) })),
  )
}

/** D5: an exercise note is pinned to its routine item and shows next time; blank is null. */
export function pinExerciseNote(
  engine: SyncEngine,
  workoutId: string,
  itemId: string,
  text: string,
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () =>
    transact(engine, workoutId, (w) => w.updateItem(itemId, { note: noteOrNull(text) })),
  )
}

/** This long after the last set, Finish offers the last set's time as the end. */
export const LATE_FINISH_MS = 60 * 60_000

export type FinishDecision =
  /** S2: show the overnight sheet, which states the end it uses. */
  | { kind: 'frozen' }
  /** Nothing done: offer Discard rather than saving an empty workout. */
  | { kind: 'discard' }
  /**
   * Always confirm first, so one stray tap never ends the workout. D7: when `undone` > 0 the
   * confirm says those sets are deleted. `lastSetAt` is there when the last set was long ago
   * (LATE_FINISH_MS): the workout most likely ended then, so the confirm offers that end.
   */
  | { kind: 'confirm'; undone: number; lastSetAt?: string }
  /** Already finished or gone (a double tap). */
  | { kind: 'gone' }

/**
 * What tapping Finish should do. An `end` chosen on the overnight sheet settles the freeze, not
 * the undone sets: those still confirm (D7) or offer Discard.
 */
export function finishDecision(
  view: RowReader,
  workoutId: string,
  opts: WriteOpts & { end?: string },
): FinishDecision {
  const workout = workoutOf(view, workoutId)
  if (workout === null || isFinished(workout)) return { kind: 'gone' }
  if (opts.end === undefined && freezeOf(view, workoutId, opts) === 'frozen')
    return { kind: 'frozen' }
  const undone = undoneSets(workout.sets).length
  if (undone === workout.sets.length) return { kind: 'discard' }
  const lastSetAt = defaultFinishEnd(workout)
  const late =
    opts.end === undefined && Date.parse(opts.now) - Date.parse(lastSetAt) >= LATE_FINISH_MS
  return { kind: 'confirm', undone, ...(late ? { lastSetAt } : {}) }
}

export type PrimaryAction =
  /** Log the current set as shown (its draft when it has one). */
  | { kind: 'done'; setId: string }
  /** The current set lacks weight or reps (core completeBlocker): open its editor. */
  | { kind: 'enter'; setId: string }
  /** Every set is done. */
  | { kind: 'finish' }
  /** No sets yet. */
  | { kind: 'none' }

/**
 * What the screen's one primary slot does now. Its role changes after each log (Done, then the
 * next set, then Finish), so every press on it goes through the repeat-tap guard first.
 */
export function primaryAction(
  view: RowReader,
  workoutId: string,
  drafts: readonly Draft[] = [],
  pointer: string | null = null,
): PrimaryAction {
  const session = sessionView(view, workoutId, drafts, pointer)
  if (session === null || session.groups.length === 0) return { kind: 'none' }
  const setId = session.currentSetId
  if (setId === null) return { kind: 'finish' }
  for (const group of session.groups) {
    const set = group.sets.find((s) => s.id === setId)
    if (set === undefined) continue
    const blocker = completeBlocker(set.draft ?? set, {
      loadKind: group.exercise?.loadKind ?? 'external',
    })
    return blocker === null ? { kind: 'done', setId } : { kind: 'enter', setId }
  }
  return { kind: 'none' }
}

/** How long after a finish its Undo is offered: long enough to catch a stray tap or a quick
 * second thought, short enough that a summary left open never reopens a stale workout later. */
export const FINISH_UNDO_MS = 10 * 60_000

/** A finish's Undo: the writes to reverse plus the device-local session state it dropped. */
export interface FinishUndo {
  readonly kind: 'finish'
  token: UndoToken
  finishedAtMs: number
  /** C2 swap records as [setId, fromExerciseId]. */
  swaps: [string, string][]
  layout: SessionLayout | null
  /** D2: a Resume from the overnight prompt, so the reopened session is not frozen again. */
  resumedAtMs: number | null
}

export type FinishResult =
  /** `undo` reopens the workout (reopenWorkout) within FINISH_UNDO_MS. */
  | { status: 'finished'; deleted: number; endedAt: string; undo: FinishUndo }
  | { status: 'gone' }
  | { status: 'failed'; error: unknown }

/**
 * D7: delete the undone sets (the caller confirms with their count first), then set endedAt.
 * The end is `opts.end` when chosen; otherwise now, or for a frozen session (S2) the last
 * completed set's time, so overnight time is never logged silently. Finish is the remedy for a
 * frozen session, so it is never refused as frozen. A second Finish reports `gone`.
 */
export function finishWorkout(
  engine: SyncEngine,
  workoutId: string,
  opts: WriteOpts & { end?: string },
): FinishResult {
  const view = engine.view()
  const workout = workoutOf(view, workoutId)
  if (workout === null || isFinished(workout)) return { status: 'gone' }
  const endedAt =
    opts.end ??
    (freezeOf(view, workoutId, opts) === 'frozen' ? defaultFinishEnd(workout) : opts.now)
  const undone = undoneSets(setRowsOf(view, workoutId))
  const result = transact(engine, workoutId, (w) => {
    // Children first (a per-side right row hangs off its left row).
    for (const row of [...undone].reverse()) w.deleteSet(row.id)
    w.updateWorkout(workoutId, { endedAt })
  })
  if (result.status === 'failed') return result
  const undo: FinishUndo = {
    kind: 'finish',
    token: result.undo,
    finishedAtMs: Date.parse(opts.now),
    swaps: [],
    layout: null,
    resumedAtMs: null,
  }
  // The session's local state is dropped (its blocks are kept); Undo puts the rest back.
  const store = opts.store
  if (store !== undefined) {
    try {
      const drafts = store.draftsFor(workoutId)
      if (drafts.length > 0) result.undo.drafts = drafts
      undo.swaps = store.swapsFor(workoutId)
      undo.layout = store.layout(workoutId)
      undo.resumedAtMs = store.ui(workoutId).resumedAtMs
    } catch {
      // Local and best effort: without them Undo still brings back every set.
    }
    try {
      store.dropSession(workoutId, { keepBlocks: true })
    } catch {
      // Leftover local state for a closed session is never read again.
    }
  }
  return { status: 'finished', deleted: undone.length, endedAt, undo }
}

/** True while a finish's Undo is still offered. */
export function canReopen(undo: FinishUndo, nowMs: number): boolean {
  return nowMs - undo.finishedAtMs <= FINISH_UNDO_MS
}

export type ReopenResult =
  | { status: 'reopened' }
  /** One workout is open at a time: finish or discard that one first. */
  | { status: 'open' }
  /** More than FINISH_UNDO_MS after the finish: nothing is written. */
  | { status: 'expired' }
  /** Deleted, or already open again (a double tap). */
  | SetGone
  | { status: 'failed'; error: unknown }

/**
 * Undo a Finish: clears endedAt and puts back the not-done sets the finish deleted (under new
 * ids, in their places), as one engine transaction, then their drafts, blocks and swap records,
 * the session's layout and any Resume. Nothing is written when another workout is open, the
 * Undo expired or the write fails.
 */
export function reopenWorkout(
  engine: SyncEngine,
  undo: FinishUndo,
  deps: { newId: () => string },
  opts: WriteOpts,
): ReopenResult {
  const { token } = undo
  const view = engine.view()
  const workout = workoutOf(view, token.workoutId)
  if (workout === null || !isFinished(workout)) return GONE
  if (!canReopen(undo, Date.parse(opts.now))) return { status: 'expired' }
  if (activeWorkoutId(view) !== null) return { status: 'open' }
  let ids = new Map<string, string>()
  try {
    engine.transaction(() => {
      ids = reverse(rawWriter(engine), token, deps.newId)
    })
  } catch (error) {
    return { status: 'failed', error }
  }
  const store = opts.store
  if (store !== undefined) {
    settleBlocks(store, token.workoutId, ids)
    restoreDrafts(engine.view(), opts, token, ids)
    try {
      store.transaction(() => {
        const byFrom = new Map<string, string[]>()
        for (const [setId, from] of undo.swaps)
          byFrom.set(from, [...(byFrom.get(from) ?? []), ids.get(setId) ?? setId])
        for (const [from, setIds] of byFrom) store.recordSwap(token.workoutId, setIds, from)
        if (undo.layout !== null) store.setLayout(token.workoutId, undo.layout)
        if (undo.resumedAtMs !== null)
          store.setUi({ ...store.ui(token.workoutId), resumedAtMs: undo.resumedAtMs })
      })
    } catch {
      // Device-local and best effort; the reopened sets are written.
    }
  }
  return { status: 'reopened' }
}

function dropLocal(store: SessionStore | undefined, workoutId: string): void {
  try {
    store?.dropSession(workoutId)
  } catch {
    // Leftover local state for a closed session is never read again.
  }
}

/**
 * True when an editor is open on a set that no longer exists. A `gone` result closes the editor
 * only then: an undo that is gone for other rows leaves an editor on another set open.
 */
export function editorSetGone(view: RowReader, editingSetId: string | null): boolean {
  return editingSetId !== null && view.read('sets', editingSetId) === undefined
}

/**
 * Forgets device-local records (drafts, swaps, blocks, layout, ...) of workouts no longer in the
 * replica: deleted on another device, by an agent, or by a history reset. Best effort.
 */
export function forgetGoneWorkouts(engine: Pick<SyncEngine, 'view'>, store: SessionStore): void {
  try {
    // The engine's view now, never a render's: a workout started since then is not gone.
    const view = engine.view()
    const gone = store.workoutIds().filter((id) => view.read('workouts', id) === undefined)
    if (gone.length === 0) return
    store.transaction(() => {
      for (const id of gone) store.dropSession(id)
    })
  } catch {
    // Stale local rows are never shown; the next sweep tries again.
  }
}

/** Delete the session and its sets (a soft tombstone that syncs), and its local drafts. */
export function discardWorkout(
  engine: SyncEngine,
  workoutId: string,
  opts: { store?: SessionStore } = {},
): { status: 'discarded' } | { status: 'gone' } | { status: 'failed'; error: unknown } {
  if (engine.view().read('workouts', workoutId) === undefined) return { status: 'gone' }
  try {
    engine.mutate('deleteWorkout', { id: workoutId })
  } catch (error) {
    return { status: 'failed', error }
  }
  dropLocal(opts.store, workoutId)
  return { status: 'discarded' }
}

/**
 * The finish summary's PRs carry the exercise name for display, and whether the load is
 * assistance (C8), so it reads "20 kg assist".
 */
export type SummaryPr = PrEvent & {
  exerciseName: string
  assisted: boolean
  /** Step 3d: what the record set's load is, from that set. */
  basis: LoadBasis | null
}

export interface FinishSummary {
  name: string | null
  startedAt: string
  endedAt: string | null
  durationMs: number
  setsDone: number
  volume: { kg: number; partial: boolean }
  prs: SummaryPr[]
}

export function finishSummary(view: RowReader, workoutId: string): FinishSummary | null {
  const workouts = workoutsOf(view)
  const workout = workouts.find((w) => w.id === workoutId)
  if (workout === undefined) return null
  const lookup = lookupOf(view)
  const basisOf = basisLookup(view)
  const setOf = new Map(workout.sets.map((set) => [set.id, set]))
  const end = workout.endedAt === null ? Number.NaN : Date.parse(workout.endedAt)
  return {
    name: workout.name,
    startedAt: workout.startedAt,
    endedAt: workout.endedAt,
    durationMs: Number.isFinite(end) ? Math.max(0, end - Date.parse(workout.startedAt)) : 0,
    setsDone: workout.sets.filter((set) => set.completedAt !== null).length,
    volume: workoutVolumeKg(workout.sets, lookup),
    prs: findPrEvents(workouts, lookup)
      .filter((event) => event.workoutId === workoutId)
      .map((event) => ({
        ...event,
        exerciseName: lookup(event.exerciseId)?.name ?? 'Unknown exercise',
        assisted: lookup(event.exerciseId)?.loadKind === 'assisted',
        basis: basisOf(setOf.get(event.setId) ?? {}, lookup(event.exerciseId)),
      })),
  }
}

// ---------------------------------------------------------------------------------------------
// C2 swap and C1 station during a session; S20 load hint

/** Done-or-not set rows of the given exercises across all workouts, as S20 load sources. */
function loadSources(view: RowReader, exerciseIds: ReadonlySet<string>): LoadSource[] {
  const lookup = lookupOf(view)
  return view.list('sets').flatMap((row) => {
    const set = setRow.parse(row)
    if (!exerciseIds.has(set.exerciseId)) return []
    const exercise = lookup(set.exerciseId)
    return [
      {
        exerciseId: set.exerciseId,
        loadMeans: set.loadMeans ?? (exercise === undefined ? null : loadMeansOf(exercise)),
        machine: exercise === undefined ? null : machineOf(set, exercise),
        kind: set.kind,
        load: set.load,
        completedAt: set.completedAt,
      },
    ]
  })
}

/**
 * S20: the load a swapped-in exercise starts from (comparable history only), else null. Step 3e:
 * at a station it is that machine's own latest load, else the exercise's from elsewhere, under
 * the meaning the station logs.
 */
function swapPrefill(view: RowReader, exerciseId: string, stationId: string | null): Load | null {
  const exercise = lookupOf(view)(exerciseId)
  if (exercise === undefined) return null
  return loadPrefill(
    loadTarget(view, exercise, stationId),
    loadSources(view, new Set([exerciseId])),
  ).load
}

export type SwapResult =
  | Saved
  | Refusal
  /** Nothing left to swap (every set is logged), or the exercise is not in this session. */
  /** `same_exercise`: swapping for itself would only overwrite the planned loads. */
  /**
   * `half_logged`: a parent and its child (a drop or burst under its set, or a per-side pair) are
   * split between logged and undone; a child must share its parent's exercise, so neither moves.
   */
  | {
      status: 'refused'
      reason: 'nothing_left' | 'per_side' | 'unknown_exercise' | 'same_exercise' | 'half_logged'
    }

/**
 * C2 "This workout only": the not-yet-completed sets of the block holding `setId` (never another
 * block of the same exercise) become `toExerciseId` at `stationId`; logged sets keep the original exercise and station. S20: their loads come
 * from the new exercise's comparable history, else stay empty (the hint names the old load).
 * A per-side lift and a two-handed one never swap into each other (their rows differ).
 */
export function swapInWorkout(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  toExerciseId: string,
  opts: WriteOpts & { stationId?: string | null },
): SwapResult {
  const view = engine.view()
  const block = blockOf(setRowsOf(view, workoutId), setId, recordedOf(opts.store, workoutId))
  const fromExerciseId = block[0]?.exerciseId
  if (fromExerciseId === undefined) return { status: 'refused', reason: 'nothing_left' }
  if (fromExerciseId === toExerciseId) return { status: 'refused', reason: 'same_exercise' }
  const lookup = lookupOf(view)
  const to = lookup(toExerciseId)
  if (to === undefined) return { status: 'refused', reason: 'unknown_exercise' }
  if ((lookup(fromExerciseId)?.perSide ?? false) !== to.perSide)
    return { status: 'refused', reason: 'per_side' }
  const open = block.filter((row) => row.completedAt === null)
  if (open.length === 0) return { status: 'refused', reason: 'nothing_left' }
  // A child row must share its parent's exercise, and store rules check only a written row's own
  // parent, so a swap that moves one side of a parent-child link and not the other is refused.
  const swapped = new Set(open.map((row) => row.id))
  const split = setRowsOf(view, workoutId).some(
    (row) => row.parentId != null && swapped.has(row.id) !== swapped.has(row.parentId),
  )
  if (split) return { status: 'refused', reason: 'half_logged' }
  const prefill = swapPrefill(view, toExerciseId, opts.stationId ?? null)
  return guarded(engine, workoutId, opts, () => {
    const result = transact(engine, workoutId, (w) => {
      for (const row of open)
        w.updateSet(row.id, {
          exerciseId: toExerciseId,
          stationId: opts.stationId ?? null,
          load: row.kind === 'working' ? prefill : null,
        })
    })
    if (result.status === 'saved') {
      if (opts.store)
        clearDrafts(
          opts.store,
          result.undo,
          open.map((row) => row.id),
        )
      try {
        const recorded = opts.store?.recordSwap(
          workoutId,
          open.map((row) => row.id),
          fromExerciseId,
        )
        if (recorded !== undefined && recorded.length > 0) result.undo.swapped = recorded
      } catch {
        // The hint is a convenience; the empty load is the guard (S20).
      }
    }
    return result
  })
}

/**
 * S20: "Last on Barbell Bench Press: 80 kg" for an undone set with no load and no comparable
 * history, from the exercise it was swapped from or its own history under another meaning.
 */
export function loadHint(
  view: RowReader,
  setId: string,
  store: SwapSources | undefined,
  unit: 'kg' | 'lb',
): string | null {
  const row = view.read('sets', setId)
  if (row === undefined) return null
  const set = setRow.parse(row) as SetRowData
  if (set.completedAt !== null || set.load !== null) return null
  const lookup = lookupOf(view)
  const exercise = lookup(set.exerciseId)
  if (exercise === undefined) return null
  const from = swapSourceOf(store)(setId)
  const ids = new Set([set.exerciseId, ...(from === null ? [] : [from])])
  const { load, hint } = loadPrefill(
    {
      exerciseId: set.exerciseId,
      loadMeans: setLoadMeans(set, exercise),
      machine: machineOf(set, exercise),
    },
    loadSources(view, ids),
  )
  if (load !== null || hint === null || hint.load === null) return null
  const name = lookup(hint.exerciseId)?.name ?? 'another exercise'
  return `Last on ${name}: ${loadText(hint.load, unit, hint.loadMeans)}`
}

/**
 * C1: the station for an exercise block's sets. It can change until a set of the block is
 * logged; after that it is fixed (`locked`) and changing it needs a swap.
 */
export function setStation(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  stationId: string | null,
  opts: WriteOpts,
): Saved | Refusal | { status: 'locked' } {
  const block = blockOf(
    setRowsOf(engine.view(), workoutId),
    setId,
    recordedOf(opts.store, workoutId),
  )
  if (block.some((row) => row.completedAt !== null)) return { status: 'locked' }
  // Step 3e: a machine's numbers are its own. When the change moves the block to another machine
  // or another load meaning, its working sets take that machine's latest load (else the
  // exercise's from elsewhere, else empty), like a swap; a free weight moved between racks keeps
  // its planned loads.
  const view = engine.view()
  const first = block[0]
  const exercise = first === undefined ? undefined : lookupOf(view)(first.exerciseId)
  let reload: { load: Load | null } | null = null
  if (first !== undefined && exercise !== undefined) {
    const before = loadTarget(view, exercise, first.stationId ?? null)
    const after = loadTarget(view, exercise, stationId)
    if (before.machine !== after.machine || before.loadMeans !== after.loadMeans)
      reload = { load: loadPrefill(after, loadSources(view, new Set([exercise.id]))).load }
  }
  const result = guarded(engine, workoutId, opts, () =>
    transact(engine, workoutId, (w) => {
      for (const row of block)
        w.updateSet(
          row.id,
          reload === null
            ? { stationId }
            : { stationId, load: row.kind === 'working' ? reload.load : null },
        )
    }),
  )
  // A draft is shown and logged before the row's own load: one typed for the old machine or
  // meaning goes with the loads it was typed over, as on a swap.
  if (result.status === 'saved' && reload !== null && opts.store)
    clearDrafts(
      opts.store,
      result.undo,
      block.map((row) => row.id),
    )
  return result
}

/** C2 "Also update my plan": the routine item with the exercise swapped, not yet written. */
export interface PlanSwapPreview {
  before: RoutineItem
  /** Sets, reps, rest and rule kept; only the exercise and station change. */
  item: RoutineItem
  /** Where the next session starts: the new exercise's comparable history, else empty. */
  startLoad: Load | null
  /** Step 3d: what that load is at the new exercise's station. */
  startBasis: LoadBasis | null
}

export function previewPlanSwap(
  view: RowReader,
  itemId: string,
  toExerciseId: string,
  stationId: string | null,
): PlanSwapPreview | null {
  const row = view.read('routine_items', itemId)
  if (row === undefined || typeof row.routineId !== 'string') return null
  const before = routineOf(view, row.routineId)?.items.find((item) => item.id === itemId)
  if (before === undefined) return null
  return {
    before,
    item: { ...before, exerciseId: toExerciseId, stationId },
    startLoad: swapPrefill(view, toExerciseId, stationId),
    startBasis: plannedBasis(view, lookupOf(view)(toExerciseId), stationId),
  }
}

/** Accepting the preview writes only that item's exercise and station. */
export function acceptPlanSwap(
  engine: SyncEngine,
  preview: PlanSwapPreview,
): { status: 'saved' } | { status: 'failed'; error: unknown } {
  try {
    engine.mutate('updateRoutineItem', {
      id: preview.item.id,
      patch: { exerciseId: preview.item.exerciseId, stationId: preview.item.stationId ?? null },
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
