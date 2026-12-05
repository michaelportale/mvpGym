// The Train session model (app Task 4; session spec S1-S4, S9; owner decisions D2, D4, D5, D7).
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
  isOver,
  type Load,
  lastActivityMs,
  moveWithGroups,
  nextSession,
  nextSessionLine,
  openWorkoutId,
  type PlausibilityFlag,
  type PrEvent,
  planItem,
  planRow,
  planSession,
  type Rest,
  type Routine,
  type RoutineItem,
  type RowReader,
  restSecondsFor,
  restsAfterSet,
  type SetKind,
  type SetLog,
  type SyncEngine,
  setRow,
  startRest,
  startSessionMutations,
  type TrainingRow,
  undoneSets,
  type WarmupSet,
  type Workout,
  warmupPromptFor,
  workoutVolumeKg,
} from '@gym-next/core'
import { newRowId } from './ids.ts'
import type { Draft, SessionStore } from './session-store.ts'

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
  /**
   * 1-based number within its exercise block (a per-side pair shares one number). Warm-ups are
   * numbered on their own (W1, W2), so the working sets still read 1, 2, 3.
   */
  number: number
  kind: SetKind
  load: Load | null
  reps: number | null
  /** Reps in reserve as stored (S9); null when not entered. */
  rir: number | null
  side: 'left' | 'right' | null
  done: boolean
  /** S1: typed values not logged; shown in draft style, never counted or synced. */
  draft: { load: Load | null; reps: number | null; rir: number | null; notSaved: boolean } | null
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

export function sessionView(
  view: RowReader,
  workoutId: string,
  drafts: readonly Draft[] = [],
): SessionView | null {
  const workout = workoutOf(view, workoutId)
  if (workout === null) return null
  const lookup = lookupOf(view)
  const rows = setRowsOf(view, workoutId)
  const grouped = blocks(rows)
  const items = itemsForBlocks(routineOf(view, workout.routineId), grouped)
  const draftOf = new Map(drafts.map((d) => [d.setId, d]))
  const groups = grouped.map((block, index): ExerciseGroup => {
    const first = block[0] as SetRowData
    const exercise = lookup(first.exerciseId) ?? null
    let number = 0
    let warmups = 0
    return {
      key: first.id,
      exerciseId: first.exerciseId,
      name: exercise?.name ?? 'Unknown exercise',
      exercise,
      item: items[index] ?? null,
      sets: block.map((row) => {
        const warmup = row.kind === 'warmup'
        const counts = row.side !== 'right' || row.parentId === null
        if (counts && warmup) warmups += 1
        else if (counts) number += 1
        const draft = row.completedAt === null ? draftOf.get(row.id) : undefined
        return {
          id: row.id,
          number: warmup ? warmups : number,
          kind: row.kind,
          load: row.load,
          reps: row.reps,
          rir: row.rir,
          side: row.side ?? null,
          done: row.completedAt !== null,
          draft:
            draft === undefined
              ? null
              : { load: draft.load, reps: draft.reps, rir: draft.rir, notSaved: draft.notSaved },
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

/** Routine items with no block in the session (removed, say): they can be added back, planned. */
export function missingItems(view: RowReader, workoutId: string): RoutineItem[] {
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  if (routine === null) return []
  const used = new Set(
    itemsForBlocks(routine, blocks(setRowsOf(view, workoutId))).flatMap((i) => (i ? [i.id] : [])),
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
  bar: Load | null
}

export function trainingSettings(view: RowReader): TrainingSettings {
  const row = view.list('settings')[0]
  const rest = row?.restSeconds
  const bar = row?.bar as { value?: unknown; unit?: unknown } | null | undefined
  return {
    restSeconds: typeof rest === 'number' && Number.isInteger(rest) && rest > 0 ? rest : null,
    bar:
      bar != null && typeof bar.value === 'number' && (bar.unit === 'kg' || bar.unit === 'lb')
        ? { value: bar.value, unit: bar.unit }
        : null,
  }
}

/**
 * S4: the rest that logging `setId` starts, or null (a warm-up, or a superset round not yet
 * closed). Its length is the block's routine item rest (the longest in its superset), else the
 * settings default, else the register's 90 s.
 */
export function restAfterLog(
  view: RowReader,
  workoutId: string,
  setId: string,
  nowMs: number,
): Rest | null {
  const rows = setRowsOf(view, workoutId)
  const set = rows.find((row) => row.id === setId)
  if (set === undefined) return null
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  const grouped = blocks(rows)
  const items = itemsForBlocks(routine, grouped)
  const item = items[grouped.findIndex((block) => block.some((row) => row.id === setId))] ?? null
  const group = item?.group ?? null
  const groupItems =
    group === null ? [] : (routine?.items ?? []).filter((other) => other.group === group)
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

/** Leaving the app: the open editor's values become a draft, with the UI state, in one write. */
export function backgroundSession(
  store: SessionStore,
  workoutId: string,
  editor: EditorValues | null,
  nowMs: number,
): void {
  store.transaction(() => {
    if (editor !== null) {
      const { setId, ...values } = editor
      keepDraft(store, { id: setId, workoutId }, values, nowMs)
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
  // Never reopen an editor for a set that is gone or already logged.
  const row = view?.read('sets', ui.keypadSetId)
  const stale = view !== undefined && (row === undefined || row.completedAt != null)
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
  return {
    startWorkout: (args) => void engine.mutate('startWorkout', args),
    updateSet: (id, patch) => void engine.mutate('updateSet', { id, patch }),
    logSet: (row) => void engine.mutate('logSet', row),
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
 * deleted id cannot be reused), and parentId links are remapped to the new ids.
 */
function reverse(w: Writer, token: UndoToken, newId: () => string): void {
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

/** Undo one action: refused while frozen, and all-or-nothing like the action itself. */
export function undo(
  engine: SyncEngine,
  token: UndoToken,
  deps: { newId: () => string },
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, token.workoutId, opts, () => {
    const result = transact(engine, token.workoutId, (w) => reverse(w, token, deps.newId))
    if (result.status === 'saved') settleRest(engine.view(), opts.store, token.workoutId)
    return result
  })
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
  if (activeWorkoutId(engine.view()) !== null) throw new RangeError('a workout is already open')
}

/** Throws the write error after rolling back, so a failed start leaves no half-started workout. */
function started(result: ReturnType<typeof transact>, workoutId: string): string {
  if (result.status === 'failed') throw result.error
  return workoutId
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
  const result = transact(engine, workoutId, (w) => {
    for (const { name, args } of writes) {
      const row = args as Record<string, unknown> & { id: string }
      if (name === 'startWorkout') w.startWorkout(row)
      else w.logSet(row)
    }
  })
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

export type CompleteResult =
  /** `rest` is the rest this log started (S4), null when it started none. */
  | { status: 'logged'; undo: UndoToken; rest: Rest | null }
  /** Plausibility flags: ask, then call again with `confirmed: true`. */
  | { status: 'confirm'; flags: PlausibilityFlag[] }
  /** A second tap on a done set: nothing written. */
  | { status: 'already_done' }
  /** Nothing is ever completed with an unknown load or blank reps: open the editor. */
  | { status: 'blocked'; missing: 'load' | 'reps' }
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
    // Warm-ups never count toward plausibility (S8): a ramp step is meant to be light.
    if (!opts.confirmed && set.kind === 'working') {
      const flags = checkSet(
        { exerciseId: set.exerciseId, ...values },
        { prescribed: { load: set.load, reps: set.reps }, workouts: workoutsOf(view) },
      )
      if (flags.length > 0) return { status: 'confirm', flags }
    }
    const completed: SetRowData = { ...set, ...values, completedAt: opts.now }
    const patches = fillForwardPatches(setRowsOf(view, set.workoutId), completed)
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
          store.clearDraft(setId)
          rest = restAfterLog(engine.view(), set.workoutId, setId, Date.parse(opts.now))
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
  if (edit.rir !== undefined && rirApplies(set)) patch.rir = edit.rir
  if (edit.done === false) patch.completedAt = null
  if (Object.keys(patch).length === 0)
    return { status: 'saved', undo: { workoutId: set.workoutId, ops: [] } }
  return guarded(engine, set.workoutId, opts, () => {
    const result = transact(engine, set.workoutId, (w) => w.updateSet(setId, patch))
    if (result.status === 'saved') settleRest(engine.view(), opts.store, set.workoutId)
    return result
  })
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
  for (const patch of [...patches].reverse()) w.updateSet(patch.id, { position: patch.position })
  for (const row of make(positions)) w.logSet(row)
}

function newSetRows(
  template: { workoutId: string; exerciseId: string; load: Load | null; reps: number | null },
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
    return transact(engine, set.workoutId, (w) =>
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

/** Delete rows, children first, then forget their drafts. */
function deleteRows(
  engine: SyncEngine,
  workoutId: string,
  rows: readonly SetRowData[],
  opts: WriteOpts,
): Saved | { status: 'failed'; error: unknown } {
  const result = transact(engine, workoutId, (w) => {
    for (const row of [...rows].reverse()) w.deleteSet(row.id)
  })
  if (result.status === 'saved' && opts.store) {
    const store = opts.store
    try {
      store.transaction(() => {
        for (const row of rows) store.clearDraft(row.id)
      })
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
): Saved | { status: 'last_set' } | Refusal {
  const set = readSet(engine, setId)
  const rows = setRowsOf(engine.view(), set.workoutId)
  const target = set.side === 'right' && set.parentId != null ? set.parentId : setId
  const doomed = rows.filter((row) => row.id === target || row.parentId === target)
  if (blockOf(rows, setId).every((row) => doomed.includes(row))) return { status: 'last_set' }
  return guarded(engine, set.workoutId, opts, () => deleteRows(engine, set.workoutId, doomed, opts))
}

/** Remove the block holding `setId`, logged sets included, and its drafts; Undo brings it back. */
export function removeExercise(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  opts: WriteOpts,
): Saved | Refusal {
  return guarded(engine, workoutId, opts, () =>
    deleteRows(engine, workoutId, blockOf(setRowsOf(engine.view(), workoutId), setId), opts),
  )
}

/** A block plus its superset group (a superset is the run of blocks sharing a group). */
function units(
  rows: readonly SetRowData[],
): { id: string; group: string | null; rows: SetRowData[] }[] {
  return blocks(rows).map((block) => ({
    id: (block[0] as SetRowData).id,
    group: block[0]?.group ?? null,
    rows: block,
  }))
}

export type MoveResult =
  | { status: 'moved'; undo: UndoToken; name: string; position: number }
  /** Already first (up) or last (down). */
  | { status: 'refused' }
  | Refusal

/**
 * S3: move the exercise holding `setId` up or down one place. A superset moves as a whole, and a
 * single exercise jumps a whole superset (core's moveWithGroups). `position` is the 1-based place
 * it lands at, for the announcement.
 */
export function moveExercise(
  engine: SyncEngine,
  workoutId: string,
  setId: string,
  direction: 'up' | 'down',
  opts: WriteOpts,
): MoveResult {
  return guarded(engine, workoutId, opts, (): MoveResult => {
    const view = engine.view()
    const rows = setRowsOf(view, workoutId)
    const entries = units(rows)
    const moving = entries.find((entry) => entry.rows.some((row) => row.id === setId))
    if (moving === undefined) throw new RangeError(`no set ${setId}`)
    const moved = moveWithGroups(entries, moving.id, direction === 'up' ? -1 : 1)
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

/** Rows for an item's planned sets (planItem), with per-side parents linked. */
function plannedRows(
  item: RoutineItem,
  exercise: Exercise,
  view: RowReader,
  workoutId: string,
  routineId: string,
  positions: number[],
  newId: () => string,
): SetRowData[] {
  const routine = routineOf(view, routineId)
  let offset = 0
  for (const other of routine?.items ?? []) {
    if (other.id === item.id) break
    if (other.exerciseId === item.exerciseId) offset += other.targetSets
  }
  const plan = planItem(item, exercise, workoutsOf(view), { routineId, offset })
  const ids: string[] = []
  return plan.sets.map((set, i) => {
    const id = newId()
    ids.push(id)
    return {
      id,
      workoutId,
      position: positions[i] ?? i,
      exerciseId: set.exerciseId,
      kind: 'working',
      load: set.load,
      reps: set.reps,
      rir: null,
      completedAt: null,
      parentId: set.parentIndex === null ? null : (ids[set.parentIndex] ?? null),
      side: set.side,
      // Added mid-session it stands alone; it never joins a superset by accident.
      group: null,
      stationId: null,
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
    const exercise = lookupOf(view)(exerciseId)
    const workout = view.read('workouts', workoutId)
    const routineId = typeof workout?.routineId === 'string' ? workout.routineId : null
    const item =
      itemId === undefined || routineId === null
        ? undefined
        : routineOf(view, routineId)?.items.find((i) => i.id === itemId)
    if (item !== undefined && exercise !== undefined && routineId !== null) {
      const count = planItem(item, exercise, []).sets.length
      return transact(engine, workoutId, (w) =>
        insertRows(
          w,
          rows,
          afterId,
          (positions) =>
            plannedRows(item, exercise, view, workoutId, routineId, positions, deps.newId),
          count,
        ),
      )
    }
    const perSide = exercise?.perSide === true
    const template = { workoutId, exerciseId, load: null, reps: null }
    return transact(engine, workoutId, (w) =>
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

/**
 * S7: the warm-up ramp to offer on the block whose key is `blockKey`, or null (core's
 * warmupPromptFor decides: first exercise for its muscle group, external load above the bar, no
 * warm-up yet, nothing done). The bar is the settings bar (D4) when set; a draft load on the first
 * working set wins over the row. Not offered inside a superset until supersets land (S12).
 */
export function warmupPrompt(
  view: RowReader,
  workoutId: string,
  blockKey: string,
  drafts: readonly Draft[] = [],
): WarmupSet[] | null {
  const rows = setRowsOf(view, workoutId)
  const grouped = blocks(rows)
  const index = grouped.findIndex((block) => block[0]?.id === blockKey)
  const block = grouped[index]
  const first = block?.[0]
  if (block === undefined || first === undefined || first.group != null) return null
  // A repeated exercise is warmed up once, on its first block.
  if (grouped.slice(0, index).some((other) => other[0]?.exerciseId === first.exerciseId))
    return null
  const workout = view.read('workouts', workoutId)
  const routine = routineOf(view, typeof workout?.routineId === 'string' ? workout.routineId : null)
  const item = itemsForBlocks(routine, grouped)[index] ?? null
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
    const ramp = warmupPrompt(view, workoutId, blockKey, opts.store?.draftsFor(workoutId) ?? [])
    if (ramp === null) return { status: 'none' }
    const rows = setRowsOf(view, workoutId)
    const block = blockOf(rows, blockKey)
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
              { workoutId, exerciseId: firstWorking.exerciseId, load: step.load, reps: step.reps },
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

export type FinishDecision =
  /** S2: show the overnight sheet, which states the end it uses. */
  | { kind: 'frozen' }
  /** Nothing done: offer Discard rather than saving an empty workout. */
  | { kind: 'discard' }
  /** D7: confirm deleting this many undone sets first. */
  | { kind: 'confirm'; undone: number }
  | { kind: 'finish' }
  /** Already finished or gone (a double tap). */
  | { kind: 'gone' }

/** What tapping Finish should do. */
export function finishDecision(
  view: RowReader,
  workoutId: string,
  opts: WriteOpts,
): FinishDecision {
  const workout = workoutOf(view, workoutId)
  if (workout === null || isFinished(workout)) return { kind: 'gone' }
  if (freezeOf(view, workoutId, opts) === 'frozen') return { kind: 'frozen' }
  const undone = undoneSets(workout.sets).length
  if (undone === workout.sets.length) return { kind: 'discard' }
  return undone > 0 ? { kind: 'confirm', undone } : { kind: 'finish' }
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
): PrimaryAction {
  const session = sessionView(view, workoutId, drafts)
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

export type FinishResult =
  | { status: 'finished'; deleted: number; endedAt: string }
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
  dropLocal(opts.store, workoutId)
  return { status: 'finished', deleted: undone.length, endedAt }
}

function dropLocal(store: SessionStore | undefined, workoutId: string): void {
  try {
    store?.dropSession(workoutId)
  } catch {
    // Leftover local state for a closed session is never read again.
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
