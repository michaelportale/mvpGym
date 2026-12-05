// The Train session model (app Task 4; session spec S1-S3; owner decisions D2, D5, D7).
// Every write goes through engine.mutate with a training mutation; the rules come from core
// (planSession, fillForwardPatches, checkSet, completeBlocker, freezeState, insertPositions, ...).
// Screens stay thin: they read sessionView and call these functions.
import {
  assembleRoutine,
  assembleWorkouts,
  checkSet,
  completeBlocker,
  defaultFinishEnd,
  type Exercise,
  type ExerciseLookup,
  exerciseLookup,
  exerciseRow,
  fillForwardPatches,
  findPrEvents,
  freezeState,
  insertPositions,
  isFinished,
  type Load,
  lastActivityMs,
  nextSession,
  nextSessionLine,
  openWorkoutId,
  type PlausibilityFlag,
  type PrEvent,
  planRow,
  planSession,
  type Routine,
  type RoutineItem,
  type RowReader,
  type SetLog,
  type SyncEngine,
  setRow,
  startSessionMutations,
  type TrainingRow,
  undoneSets,
  uuidv7,
  type Workout,
  workoutVolumeKg,
} from '@gym-next/core'
import { randomBytes } from '../../random.ts'

/** A set row as stored: a SetLog plus its workout and position. */
type SetRowData = SetLog & { workoutId: string; position: number }

export interface WriteOpts {
  /** Now, as an ISO timestamp with the device offset (clock.ts). */
  now: string
  /**
   * Device-local activity that counts toward the freeze rule: the time the user chose Resume on
   * the overnight prompt (later: drafts and rest changes).
   */
  activityMs?: number | null
}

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

/** Everything one action changed, so Undo can put it back. */
export interface UndoToken {
  ops: UndoOp[]
}

export type Saved = { status: 'saved'; undo: UndoToken }

// ---------------------------------------------------------------------------------------------
// Reading

export function workoutsOf(view: RowReader): Workout[] {
  return assembleWorkouts(view.list('workouts'), view.list('sets'))
}

/** The live custom exercises, for search. */
export function customExercises(view: RowReader): Exercise[] {
  return view.list('exercises').map((row) => exerciseRow.parse(row))
}

export function lookupOf(view: RowReader): ExerciseLookup {
  return exerciseLookup(view.list('exercises'))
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

export function routinesOf(view: RowReader): Routine[] {
  const items = view.list('routine_items')
  return view
    .list('routines')
    .map((row) => assembleRoutine(row, items))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name))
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
  /** 1-based number within its exercise block (a per-side pair shares one number). */
  number: number
  load: Load | null
  reps: number | null
  side: 'left' | 'right' | null
  done: boolean
}

export interface ExerciseGroup {
  /** The block's first set id: stable while the block exists. */
  key: string
  exerciseId: string
  name: string
  exercise: Exercise | null
  /** D5: the routine item this block came from; its note is the pinned exercise note. */
  item: RoutineItem | null
  sets: SessionSet[]
}

export interface SessionView {
  workout: Workout
  groups: ExerciseGroup[]
  /** S1: the first set not done, in order; null when every set is done. */
  currentSetId: string | null
  doneCount: number
  undoneCount: number
  volume: { kg: number; partial: boolean }
}

/** Consecutive rows of one exercise form a block; a repeated exercise makes a new block. */
function blocks(rows: readonly SetRowData[]): SetRowData[][] {
  const out: SetRowData[][] = []
  for (const row of rows) {
    const last = out[out.length - 1]
    if (last !== undefined && last[0]?.exerciseId === row.exerciseId) last.push(row)
    else out.push([row])
  }
  return out
}

/** The n-th block of an exercise maps to the n-th routine item of that exercise. */
function itemsForBlocks(routine: Routine | null, groups: readonly SetRowData[][]) {
  const seen = new Map<string, number>()
  return groups.map((rows) => {
    const exerciseId = rows[0]?.exerciseId ?? ''
    const n = seen.get(exerciseId) ?? 0
    seen.set(exerciseId, n + 1)
    return routine?.items.filter((item) => item.exerciseId === exerciseId)[n] ?? null
  })
}

function routineOf(view: RowReader, routineId: string | null): Routine | null {
  if (routineId === null) return null
  const row = view.read('routines', routineId)
  return row ? assembleRoutine(row, view.list('routine_items')) : null
}

export function sessionView(view: RowReader, workoutId: string): SessionView | null {
  const workout = workoutOf(view, workoutId)
  if (workout === null) return null
  const lookup = lookupOf(view)
  const rows = setRowsOf(view, workoutId)
  const grouped = blocks(rows)
  const items = itemsForBlocks(routineOf(view, workout.routineId), grouped)
  const groups = grouped.map((block, index): ExerciseGroup => {
    const first = block[0] as SetRowData
    const exercise = lookup(first.exerciseId) ?? null
    let number = 0
    return {
      key: first.id,
      exerciseId: first.exerciseId,
      name: exercise?.name ?? 'Unknown exercise',
      exercise,
      item: items[index] ?? null,
      sets: block.map((row) => {
        if (row.side !== 'right' || row.parentId === null) number += 1
        return {
          id: row.id,
          number,
          load: row.load,
          reps: row.reps,
          side: row.side ?? null,
          done: row.completedAt !== null,
        }
      }),
    }
  })
  const undone = undoneSets(rows)
  return {
    workout,
    groups,
    currentSetId: undone[0]?.id ?? null,
    doneCount: rows.length - undone.length,
    undoneCount: undone.length,
    volume: workoutVolumeKg(rows, lookup),
  }
}

/** D2 at write time: frozen when an idle gap of 4 h or more crosses local midnight. */
export function freezeOf(view: RowReader, workoutId: string, opts: WriteOpts): 'live' | 'frozen' {
  const workout = workoutOf(view, workoutId)
  if (workout === null) return 'live'
  const last = lastActivityMs(workout, opts.activityMs ?? null)
  return freezeState(workout, last, Date.parse(opts.now))
}

// ---------------------------------------------------------------------------------------------
// Writing

/**
 * Runs a sequence of writes, recording how to undo each. If any write throws, the ones already
 * made are undone (best effort) and the action reports `failed`: it never half-happens.
 */
function transact(
  engine: SyncEngine,
  body: (w: Writer) => void,
): { status: 'saved'; undo: UndoToken } | { status: 'failed'; error: unknown } {
  const token: UndoToken = { ops: [] }
  const view = () => engine.view()
  const pick = (row: TrainingRow | undefined, keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, row?.[key] ?? null]))
  const w: Writer = {
    updateSet(id, patch) {
      const before = pick(view().read('sets', id), Object.keys(patch))
      engine.mutate('updateSet', { id, patch })
      token.ops.push({ kind: 'update', id, before })
    },
    logSet(row) {
      engine.mutate('logSet', row)
      token.ops.push({ kind: 'added', id: row.id })
    },
    deleteSet(row) {
      engine.mutate('deleteSet', { id: row.id })
      token.ops.push({ kind: 'removed', row })
    },
    updateWorkout(id, patch) {
      const before = pick(view().read('workouts', id), Object.keys(patch))
      engine.mutate('updateWorkout', { id, patch })
      token.ops.push({ kind: 'workout', id, before })
    },
    updateItem(id, patch) {
      const before = pick(view().read('routine_items', id), Object.keys(patch))
      engine.mutate('updateRoutineItem', { id, patch })
      token.ops.push({ kind: 'item', id, before })
    },
  }
  try {
    body(w)
    return { status: 'saved', undo: token }
  } catch (error) {
    try {
      undo(engine, token, { newId: rollbackId })
    } catch {
      // The rollback failed too; the sync badge shows any write the server later refuses.
    }
    return { status: 'failed', error }
  }
}

/** Ids for sets a rollback re-creates. */
const rollbackId = () => uuidv7(Date.now(), randomBytes(10))

interface Writer {
  updateSet(id: string, patch: Record<string, unknown>): void
  logSet(row: SetRowData): void
  deleteSet(row: SetRowData): void
  updateWorkout(id: string, patch: Record<string, unknown>): void
  updateItem(id: string, patch: Record<string, unknown>): void
}

/** Undo one action. Deleted sets come back under new ids: a deleted id cannot be reused. */
export function undo(engine: SyncEngine, token: UndoToken, deps: { newId: () => string }): void {
  const removed = token.ops
    .flatMap((op) => (op.kind === 'removed' ? [op.row] : []))
    .sort((a, b) => a.position - b.position)
  const ids = new Map<string, string>()
  // Parents (a per-side pair's left row) sort first, so a child can point at its new id.
  for (const row of removed) {
    const id = deps.newId()
    ids.set(row.id, id)
    const parentId = row.parentId == null ? null : (ids.get(row.parentId) ?? row.parentId)
    engine.mutate('logSet', { ...row, id, parentId })
  }
  for (const op of [...token.ops].reverse()) {
    if (op.kind === 'update') engine.mutate('updateSet', { id: op.id, patch: op.before })
    else if (op.kind === 'added') engine.mutate('deleteSet', { id: op.id })
    else if (op.kind === 'workout') engine.mutate('updateWorkout', { id: op.id, patch: op.before })
    else if (op.kind === 'item') engine.mutate('updateRoutineItem', { id: op.id, patch: op.before })
  }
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

function readSet(engine: SyncEngine, setId: string): SetRowData {
  const row = engine.view().read('sets', setId)
  if (row === undefined) throw new RangeError(`no set ${setId}`)
  return setRow.parse(row) as SetRowData
}

function assertNoOpenWorkout(engine: SyncEngine): void {
  if (activeWorkout(engine.view()) !== null) throw new RangeError('a workout is already open')
}

export function startFromRoutine(
  engine: SyncEngine,
  routineId: string,
  deps: { now: () => string; newId: () => string },
): string {
  assertNoOpenWorkout(engine)
  const view = engine.view()
  const routine = routineOf(view, routineId)
  if (routine === null) throw new RangeError(`no routine ${routineId}`)
  const plan = planSession(routine, lookupOf(view), workoutsOf(view))
  const workoutId = deps.newId()
  const writes = startSessionMutations(routine, plan, {
    workoutId,
    startedAt: deps.now(),
    newId: deps.newId,
  })
  for (const { name, args } of writes) engine.mutate(name, args)
  return workoutId
}

/** A session with no routine: exercises are added as you go. */
export function startEmpty(
  engine: SyncEngine,
  deps: { now: () => string; newId: () => string },
): string {
  assertNoOpenWorkout(engine)
  const id = deps.newId()
  engine.mutate('startWorkout', {
    id,
    routineId: null,
    startedAt: deps.now(),
    endedAt: null,
    name: null,
    note: null,
  })
  return id
}

export type Entry = 'as_prescribed' | { load: Load | null; reps: number | null }

export type CompleteResult =
  | { status: 'logged'; undo: UndoToken }
  /** Plausibility flags: ask, then call again with `confirmed: true`. */
  | { status: 'confirm'; flags: PlausibilityFlag[] }
  /** A second tap on a done set: nothing written. */
  | { status: 'already_done' }
  /** Nothing is ever completed with an unknown load or blank reps: open the editor. */
  | { status: 'blocked'; missing: 'load' | 'reps' }
  | Refusal

export function completeSet(
  engine: SyncEngine,
  setId: string,
  entry: Entry,
  opts: WriteOpts & { confirmed: boolean },
): CompleteResult {
  const set = readSet(engine, setId)
  if (set.completedAt !== null) return { status: 'already_done' }
  return guarded(engine, set.workoutId, opts, (): CompleteResult => {
    const view = engine.view()
    const values = entry === 'as_prescribed' ? { load: set.load, reps: set.reps } : entry
    const exercise = lookupOf(view)(set.exerciseId)
    const missing = completeBlocker(values, { loadKind: exercise?.loadKind ?? 'external' })
    if (missing !== null) return { status: 'blocked', missing }
    if (!opts.confirmed) {
      const flags = checkSet(
        { exerciseId: set.exerciseId, ...values },
        { prescribed: { load: set.load, reps: set.reps }, workouts: workoutsOf(view) },
      )
      if (flags.length > 0) return { status: 'confirm', flags }
    }
    const completed: SetRowData = { ...set, ...values, completedAt: opts.now }
    const patches = fillForwardPatches(setRowsOf(view, set.workoutId), completed)
    const result = transact(engine, (w) => {
      w.updateSet(setId, { load: values.load, reps: values.reps, completedAt: opts.now })
      for (const { id, patch } of patches) w.updateSet(id, patch)
    })
    return result.status === 'saved' ? { status: 'logged', undo: result.undo } : result
  })
}

export interface SetEdit {
  load?: Load | null
  reps?: number | null
  /** Only `false`: mark a done set not done. Completing goes through completeSet. */
  done?: false
}

/** Edit any set, during the session or after it (S3); a finished workout is never frozen. */
export function editSet(
  engine: SyncEngine,
  setId: string,
  edit: SetEdit,
  opts: WriteOpts,
): Saved | Refusal {
  const set = readSet(engine, setId)
  const patch: Record<string, unknown> = {}
  if (edit.load !== undefined) patch.load = edit.load
  if (edit.reps !== undefined) patch.reps = edit.reps
  if (edit.done === false) patch.completedAt = null
  if (Object.keys(patch).length === 0) return { status: 'saved', undo: { ops: [] } }
  return guarded(engine, set.workoutId, opts, () =>
    transact(engine, (w) => w.updateSet(setId, patch)),
  )
}

/** The rows of the block holding `setId`. */
function blockOf(rows: readonly SetRowData[], setId: string): SetRowData[] {
  return blocks(rows).find((block) => block.some((row) => row.id === setId)) ?? []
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
  // Shift later rows first, from the back, so positions never collide mid-way.
  for (const patch of [...patches].reverse()) w.updateSet(patch.id, { position: patch.position })
  for (const row of make(positions)) w.logSet(row)
}

function newSetRows(
  template: { workoutId: string; exerciseId: string; load: Load | null; reps: number | null },
  perSide: boolean,
  positions: number[],
  newId: () => string,
): SetRowData[] {
  const base = {
    workoutId: template.workoutId,
    exerciseId: template.exerciseId,
    kind: 'working' as const,
    load: template.load,
    reps: template.reps,
    rir: null,
    completedAt: null,
    group: null,
    stationId: null,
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
): Saved | Refusal {
  const set = readSet(engine, setId)
  return guarded(engine, set.workoutId, opts, () => {
    const rows = setRowsOf(engine.view(), set.workoutId)
    const block = blockOf(rows, setId)
    const last = block[block.length - 1] as SetRowData
    const perSide = last.side != null
    const template = perSide ? (block.find((r) => r.id === last.parentId) ?? last) : last
    return transact(engine, (w) =>
      insertRows(
        w,
        rows,
        last.id,
        (positions) => newSetRows(template, perSide, positions, deps.newId),
        perSide ? 2 : 1,
      ),
    )
  })
}

/** The rows to delete with a set: the set and anything hanging off it (a per-side right row). */
function withChildren(rows: readonly SetRowData[], setId: string): SetRowData[] {
  return rows.filter((row) => row.id === setId || row.parentId === setId)
}

/** Delete a set. An exercise keeps its last set unless the whole exercise is removed (S3). */
export function deleteSet(
  engine: SyncEngine,
  setId: string,
  opts: WriteOpts,
): Saved | { status: 'last_set' } | Refusal {
  const set = readSet(engine, setId)
  const rows = setRowsOf(engine.view(), set.workoutId)
  const target = set.side === 'right' && set.parentId != null ? set.parentId : setId
  const doomed = withChildren(rows, target)
  if (blockOf(rows, setId).every((row) => doomed.includes(row))) return { status: 'last_set' }
  return guarded(engine, set.workoutId, opts, () =>
    transact(engine, (w) => {
      for (const row of [...doomed].reverse()) w.deleteSet(row)
    }),
  )
}

/** Remove the block holding `setId`, logged sets included; Undo brings it back. */
export function removeExercise(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () => {
    const block = blockOf(setRowsOf(engine.view(), workoutId), setId)
    return transact(engine, (w) => {
      for (const row of [...block].reverse()) w.deleteSet(row)
    })
  })
}

/**
 * Add an exercise mid-session: one empty set (a left and right row for a per-side exercise), after
 * the block of the current set (its superset group when it has one), or at the end when all done.
 */
export function addExercise(
  engine: SyncEngine,
  workoutId: string,
  exerciseId: string,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () => {
    const view = engine.view()
    const rows = setRowsOf(view, workoutId)
    const current = undoneSets(rows)[0]
    let afterId = rows[rows.length - 1]?.id ?? null
    if (current !== undefined) {
      const index = rows.indexOf(current)
      const inBlock = (row: SetRowData) =>
        current.group != null ? row.group === current.group : row.exerciseId === current.exerciseId
      let end = index
      while (end + 1 < rows.length && inBlock(rows[end + 1] as SetRowData)) end += 1
      afterId = rows[end]?.id ?? afterId
    }
    const perSide = lookupOf(view)(exerciseId)?.perSide === true
    const template = { workoutId, exerciseId, load: null, reps: null }
    return transact(engine, (w) =>
      insertRows(
        w,
        rows,
        afterId,
        (positions) => newSetRows(template, perSide, positions, deps.newId),
        perSide ? 2 : 1,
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
    transact(engine, (w) => w.updateWorkout(workoutId, { note: noteOrNull(text) })),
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
    transact(engine, (w) => w.updateItem(itemId, { note: noteOrNull(text) })),
  )
}

export type FinishResult = { status: 'finished'; deleted: number; endedAt: string } | Refusal

/**
 * D7: delete the undone sets (the caller confirms with their count first), then set endedAt.
 * The end is `opts.end` when chosen; otherwise now, or for a frozen session (S2) the last
 * completed set's time, so overnight time is never logged silently. Finish is the remedy for a
 * frozen session, so it is never refused as frozen.
 */
export function finishWorkout(
  engine: SyncEngine,
  workoutId: string,
  opts: WriteOpts & { end?: string },
): FinishResult {
  const view = engine.view()
  const workout = workoutOf(view, workoutId)
  if (workout === null) throw new RangeError(`no workout ${workoutId}`)
  if (isFinished(workout)) throw new RangeError(`workout ${workoutId} is already finished`)
  const endedAt =
    opts.end ??
    (freezeOf(view, workoutId, opts) === 'frozen' ? defaultFinishEnd(workout) : opts.now)
  const undone = undoneSets(setRowsOf(view, workoutId))
  const result = transact(engine, (w) => {
    // Children first (a per-side right row hangs off its left row).
    for (const row of [...undone].reverse()) w.deleteSet(row)
    w.updateWorkout(workoutId, { endedAt })
  })
  return result.status === 'saved'
    ? { status: 'finished', deleted: undone.length, endedAt }
    : result
}

/** Delete the session and its sets (a soft tombstone that syncs). */
export function discardWorkout(engine: SyncEngine, workoutId: string): void {
  engine.mutate('deleteWorkout', { id: workoutId })
}

/** The finish summary's PRs carry the exercise name for display. */
export type SummaryPr = PrEvent & { exerciseName: string }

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
      })),
  }
}
