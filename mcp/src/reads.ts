// Read projections over the replica view. Every number comes from the same core/ functions the
// app uses; this file only selects rows and adds readable labels (loads as entered, plus kg).

import {
  addDays,
  assembleRoutine,
  assembleWorkouts,
  bodyweightView,
  CATALOGUE,
  coach,
  coachStateFromRows,
  currentRunPlan,
  dayIndex,
  type Exercise,
  exercisePRs,
  exerciseRow,
  goalKind,
  isDone,
  type Load,
  listWorkoutSummaries,
  liveGoals,
  loadKg,
  localDate,
  muscleBalance,
  nextSession,
  plannedMeans,
  planRow,
  previewSession,
  proposalBlocked,
  proposalRow,
  type RowReader,
  runDays,
  scheduledOn,
  strengthTrend,
  targetsFromRows,
  type Workout,
  weekdayOf,
  weekStartDay,
  weighInRow,
  withoutSpentDates,
  workoutIdsOn,
} from '@mvpgym/core'

/** The caller's clock: an instant and the local UTC offset (minutes east of UTC). */
export interface Clock {
  now: number
  utcOffsetMinutes: number
}

/** Thrown for a read that names something the replica does not hold. */
export class ReadError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ReadError'
    this.code = code
  }
}

const catalogue = new Map(CATALOGUE.map((exercise) => [exercise.id, exercise]))

export function exerciseLookup(view: RowReader) {
  return (id: string): Exercise | undefined => {
    const custom = view.read('exercises', id)
    return custom ? exerciseRow.parse(custom) : catalogue.get(id)
  }
}

const labelLoad = (load: Load | null) => (load === null ? null : { ...load, kg: loadKg(load) })

function today(clock: Clock): string {
  return localDate(clock.now, clock.utcOffsetMinutes)
}

/** Now as an ISO timestamp carrying the local offset, as the schedule rules expect. */
export function nowIso(clock: Clock): string {
  const offset = clock.utcOffsetMinutes
  const local = new Date(clock.now + offset * 60_000).toISOString().slice(0, 19)
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${local}${sign}${hh}:${mm}`
}

function workouts(view: RowReader): Workout[] {
  return assembleWorkouts(view.list('workouts'), view.list('sets'))
}

function routines(view: RowReader) {
  const items = view.list('routine_items')
  return view
    .list('routines')
    .map((row) => assembleRoutine(row, items))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name))
}

function routineOrThrow(view: RowReader, routineId: string) {
  const row = view.read('routines', routineId)
  if (!row) throw new ReadError('routine_not_found', `No routine ${routineId}`)
  return assembleRoutine(row, view.list('routine_items'))
}

function plan(view: RowReader) {
  const row = view.list('plan')[0]
  return row ? planRow.parse(row) : null
}

export function listRoutines(view: RowReader) {
  const lookup = exerciseLookup(view)
  return {
    routines: routines(view).map((routine) => ({
      id: routine.id,
      name: routine.name,
      note: routine.note,
      exercises: routine.items.map((item) => lookup(item.exerciseId)?.name ?? item.exerciseId),
    })),
  }
}

/** The routine as stored. Its numbers are targets, not what the next session prescribes. */
export function getRoutine(view: RowReader, routineId: string) {
  const lookup = exerciseLookup(view)
  const routine = routineOrThrow(view, routineId)
  return {
    ...routine,
    items: routine.items.map((item) => ({
      ...item,
      exerciseName: lookup(item.exerciseId)?.name ?? item.exerciseId,
    })),
  }
}

export function previewNextSession(view: RowReader, clock: Clock, routineId?: string) {
  const all = workouts(view)
  let chosen: { routineId: string; reason: string; on: string | null }
  if (routineId !== undefined) {
    chosen = { routineId, reason: 'requested', on: null }
  } else {
    const current = plan(view)
    const next =
      current &&
      nextSession(current, routines(view), all, {
        today: today(clock),
        nowIso: nowIso(clock),
        activeWorkoutId: null,
      })
    if (!next)
      throw new ReadError(
        'nothing_scheduled',
        'The schedule names no next session; pass routineId to preview a routine.',
      )
    chosen = next
  }
  const routine = routineOrThrow(view, chosen.routineId)
  return {
    routineId: routine.id,
    routineName: routine.name,
    reason: chosen.reason,
    on: chosen.on,
    exercises: previewSession(
      routine,
      exerciseLookup(view),
      all,
      nowIso(clock),
      plannedMeans(view),
    ),
  }
}

export function listWorkouts(view: RowReader, limit: number) {
  const summaries = listWorkoutSummaries(workouts(view), exerciseLookup(view))
  return {
    total: summaries.length,
    workouts: summaries.slice(0, limit).map((summary) => ({
      ...summary,
      prs: summary.prs.map((pr) => ({ ...pr, load: labelLoad(pr.load) })),
    })),
  }
}

/** One workout by id, or every workout started on a local date (never a guess between them). */
export function getWorkout(view: RowReader, query: { workoutId?: string; date?: string }) {
  const all = workouts(view)
  const lookup = exerciseLookup(view)
  const ids =
    query.workoutId !== undefined
      ? all.some((w) => w.id === query.workoutId)
        ? [query.workoutId]
        : []
      : workoutIdsOn(all, query.date ?? '')
  if (query.workoutId !== undefined && ids.length === 0)
    throw new ReadError('workout_not_found', `No workout ${query.workoutId}`)
  return {
    ...(query.date === undefined ? {} : { date: query.date }),
    workoutIds: ids,
    workouts: ids.flatMap((id) => {
      const workout = all.find((w) => w.id === id)
      if (!workout) return []
      return [
        {
          ...workout,
          sets: workout.sets.map((set) => ({
            ...set,
            exerciseName: lookup(set.exerciseId)?.name ?? set.exerciseId,
            load: labelLoad(set.load),
            done: isDone(set),
          })),
        },
      ]
    }),
  }
}

/** PR table per exercise trained (or one exercise), plus the e1RM trend over recent weeks. */
export function liftStats(view: RowReader, clock: Clock, exerciseId?: string, weeks = 8) {
  const all = workouts(view)
  const lookup = exerciseLookup(view)
  const trained = new Set(all.flatMap((w) => w.sets.map((set) => set.exerciseId)))
  const ids = exerciseId === undefined ? [...trained] : [exerciseId]
  const lifts = ids.flatMap((id) => {
    const exercise = lookup(id)
    if (!exercise) return []
    const prs = exercisePRs(all, exercise)
    const label = <T extends { load: Load | null } | null>(record: T) =>
      record === null ? null : { ...record, load: labelLoad(record.load) }
    return [
      {
        exerciseId: id,
        name: exercise.name,
        bestE1rm: label(prs.bestE1rm),
        heaviestLoad: label(prs.heaviestLoad),
        leastAssistance: label(prs.leastAssistance),
        mostReps: label(prs.mostReps),
        bestSetVolume: label(prs.bestSetVolume),
      },
    ]
  })
  const trend = strengthTrend(all, lookup, {
    now: clock.now,
    weeks,
    limit: Number.MAX_SAFE_INTEGER,
  })
  return {
    lifts: lifts.sort((a, b) => a.name.localeCompare(b.name)),
    trend: {
      weeks,
      lifts: exerciseId === undefined ? trend : trend.filter((t) => t.exerciseId === exerciseId),
    },
  }
}

export function muscleBalanceRead(view: RowReader, clock: Clock, days: number) {
  return muscleBalance(workouts(view), exerciseLookup(view), { nowIso: nowIso(clock), days })
}

/** Each of the next 7 local days with its dated routine, and what to train next. */
export function scheduleNext7(view: RowReader, clock: Clock) {
  const saved = plan(view)
  const current = saved && withoutSpentDates(saved, workouts(view), nowIso(clock))
  const all = routines(view)
  const names = new Map(all.map((r) => [r.id, r.name]))
  const live = new Set(names.keys())
  const start = today(clock)
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(start, i)
    const routineId = current ? scheduledOn(current, day, live) : null
    return {
      day,
      weekday: weekdayOf(day),
      routineId,
      routineName: routineId === null ? null : (names.get(routineId) ?? null),
      mark: current?.dayMarks[day] ?? null,
    }
  })
  const next =
    current &&
    nextSession(current, all, workouts(view), {
      today: start,
      nowIso: nowIso(clock),
      activeWorkoutId: null,
    })
  return {
    mode: current?.mode ?? 'none',
    days,
    next: next ? { ...next, routineName: names.get(next.routineId) ?? null } : null,
  }
}

/** The live goals, each with what its kind declares in the goal-kind registry. */
export function getGoals(view: RowReader) {
  return {
    goals: liveGoals(view).map((goal) => ({ ...goal, declares: goalKind(goal.kind) ?? null })),
  }
}

/** The body goal's daily targets with the spending estimate, its band and the caveats. */
export function getTargets(view: RowReader, clock: Clock) {
  return targetsFromRows(view, clock.now, clock.utcOffsetMinutes)
}

export function bodyWeight(view: RowReader, clock: Clock, rangeDays: number | null) {
  const weighIns = view.list('weigh_ins').map((row) => weighInRow.parse(row))
  return bodyweightView(weighIns, {
    now: clock.now,
    rangeDays,
    timeZoneOffset: clock.utcOffsetMinutes,
  })
}

/**
 * Proposed changes, newest first: the pending ones, or all of them with how each was decided.
 * `blocked` says why a pending one can no longer be approved, so its author can send a new one.
 */
export function listProposals(view: RowReader, status: 'pending' | 'all', now: number) {
  const proposals = view
    .list('proposals')
    .map((row) => proposalRow.parse(row))
    .filter((proposal) => status === 'all' || proposal.status === 'pending')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
    .map((proposal) => ({
      ...proposal,
      blocked:
        proposal.status === 'pending'
          ? (proposalBlocked(view, proposal, new Date(now).toISOString())?.reason ?? null)
          : null,
    }))
  return { proposals }
}

const round1 = (value: number) => Math.round(value * 10) / 10

/**
 * The week so far for a check-in: lifting and running against what was planned, the body goal,
 * what the coach's rules fire and how many proposals wait. Distances are kilometres. It holds no
 * heart-rate, HRV or sleep data, so the readiness rules are not evaluated here.
 */
export function weekSummary(view: RowReader, clock: Clock) {
  const day = today(clock)
  const offsetMinutes = clock.utcOffsetMinutes
  const state = coachStateFromRows(view, { today: day, nowIso: nowIso(clock), offsetMinutes })
  const at = dayIndex(day) ?? 0
  const settings = view.list('settings')[0]
  const first = weekStartDay(day, settings?.weekStart === 'sunday' ? 'sunday' : 'monday')
  const inWeek = (other: string) => {
    const i = dayIndex(other) ?? 0
    return i >= (dayIndex(first) ?? 0) && i <= at
  }
  const liftDays = new Set(
    workouts(view)
      .filter((workout) => workout.endedAt !== null)
      .map((workout) => localDate(Date.parse(workout.startedAt), offsetMinutes))
      .filter(inWeek),
  )
  const running = currentRunPlan(view)
  const weekAt = running?.version.weeks.findIndex((week) => {
    const start = dayIndex(week.start) ?? 0
    return start <= at && at < start + 7
  })
  const week = weekAt === undefined || weekAt < 0 ? undefined : running?.version.weeks[weekAt]
  return {
    today: day,
    weekStart: first,
    lifting: {
      daysTrainedThisWeek: liftDays.size,
      plannedToday: state.liftToday,
      daysTrainedLastWeek: state.liftDaysLastWeek,
    },
    running: {
      kmThisWeek: round1(state.runKmThisWeek),
      runsThisWeek: runDays(view, offsetMinutes).filter((run) => inWeek(run.day)).length,
      kmLastFourWeeks: state.runKm.map(round1),
      plan:
        running && week && weekAt !== undefined
          ? {
              goalId: running.goal.id,
              kind: running.version.kind,
              week: weekAt + 1,
              ofWeeks: running.version.weeks.length,
              phase: week.phase,
              cutback: week.cutback,
              plannedKm: week.km,
              plannedRuns: week.runs.length,
              longRunKm: week.longKm,
            }
          : null,
      missed: state.missedRuns,
    },
    bodyGoal: state.body,
    suggestions: coach(state),
    pendingProposals: listProposals(view, 'pending', clock.now).proposals.filter(
      (proposal) => proposal.blocked === null,
    ).length,
    notes: [
      'Distances are kilometres.',
      'No heart-rate, HRV or sleep data is here, so the readiness rules are not evaluated.',
      'Each suggestion cites its evidence: E verified, O observational, H heuristic, F product fact.',
    ],
  }
}
