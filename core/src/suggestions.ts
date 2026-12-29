import type { Exercise, LoadMeans } from './exercise.ts'
import { defaultStep } from './increments.ts'
import { type MachineHistory, machineHistory } from './machine-history.ts'
import { flatSetReps, type ProgressionRecommendation, recommendProgression } from './progression.ts'
import type { ProgressionRule, Routine, RoutineItem } from './routine.ts'
import { REGISTER, type Register, type RuleId, ruleValue } from './science.ts'
import { daysBetween, easierLoad, restartLoad, timeOff } from './time-off.ts'
import type { Unit } from './units.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

export type SuggestionItem = RoutineItem
export type SuggestionSet = SetLog
export type SuggestionWorkout = Workout

/** How hard the final set was when the load goes up, for the words beside it; null otherwise. */
export type EffortOutcome = 'passed' | 'near_failure' | 'unknown' | null

export interface NextTimeRecommendation extends ProgressionRecommendation {
  effort: EffortOutcome
  reviewSuggested: boolean
  ruleIds: RuleId[]
  /** False when no "Next time" line is shown: no history, progression none or an intensifier. */
  showLine: boolean
  /**
   * Step 3e: where the history came from when the item has a station: `same` is that station's
   * own sets, `different` is the exercise's other history because the station has none yet.
   */
  machine: MachineHistory['from']
  /** Days since the lift was last trained, when that changed the prescription; else null. */
  layoffDays: number | null
}

const LOAD_EPSILON_KG = 1e-6

/** Default progression for a new routine item: double progression on the default step. */
export function defaultProgression(
  exercise: Pick<Exercise, 'primary'>,
  unit: Unit,
): ProgressionRule {
  return { kind: 'double', step: defaultStep(exercise, unit), deload: null }
}

function lastSessionSets(
  workouts: readonly SuggestionWorkout[],
  exerciseId: string,
): SuggestionSet[] {
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  for (let i = ordered.length - 1; i >= 0; i--) {
    const sets = (ordered[i]?.sets ?? []).filter(
      (set) =>
        isDone(set) &&
        set.kind === 'working' &&
        set.exerciseId === exerciseId &&
        set.reps !== null &&
        Number.isInteger(set.reps) &&
        set.reps >= 0,
    )
    if (sets.length > 0) return sets
  }
  return []
}

type Reps = RoutineItem['reps']

/** One item's place among the items of its routine that use the same exercise. */
export interface RoutineSlot {
  /** Null outside a routine: only the reps then say which history is comparable. */
  routineId: string | null
  /** Planned sets of the same exercise before this item. */
  offset: number
  /** Which of `ranges` is this item's. */
  index: number
  /** The rep range of each of the routine's items with this exercise, in order. */
  ranges: readonly Reps[]
  /** How many sets each of those items may ask for, in the same order. */
  targets: readonly number[]
}

const mostSets = ({ progression, targetSets }: RoutineItem): number =>
  Math.max(targetSets, (progression.kind === 'triple' ? progression.maxSets : null) ?? 0)

export function routineSlot(routine: Pick<Routine, 'id' | 'items'>, itemId: string): RoutineSlot {
  const exerciseId = routine.items.find((item) => item.id === itemId)?.exerciseId
  const same = routine.items.filter((item) => item.exerciseId === exerciseId)
  const index = Math.max(
    0,
    same.findIndex((item) => item.id === itemId),
  )
  return {
    routineId: routine.id,
    offset: same.slice(0, index).reduce((sum, item) => sum + item.targetSets, 0),
    index,
    ranges: same.map((item) => item.reps),
    targets: same.map(mostSets),
  }
}

/** 1 to 5, 6 to 12, 13 and up: loads compare within a band, not across. */
const repBand = (reps: number): number => (reps <= 5 ? 0 : reps <= 12 ? 1 : 2)

/** Reps in the range, or in the band its middle falls in. */
const comparable = (reps: number, range: Reps): boolean =>
  (reps >= range.min && reps <= range.max) || repBand(reps) === repBand((range.min + range.max) / 2)

const isCounted = (set: SetLog, exerciseId: string): boolean =>
  set.exerciseId === exerciseId && set.kind === 'working' && isDone(set) && set.reps !== null

/**
 * The exercise's done sets as the blocks they were done in. A block ends at another exercise or
 * another load; single sets at one load with other work between them are rounds of one superset.
 */
function blocksOf(workout: SuggestionWorkout, exerciseId: string): SetLog[][] {
  const runs: SetLog[][] = []
  let last: SetLog | null = null
  for (const set of workout.sets) {
    const counted = isCounted(set, exerciseId)
    if (counted) {
      const run = runs[runs.length - 1]
      if (run && last && sameKg(last.load, set.load)) run.push(set)
      else runs.push([set])
    }
    if (counted || set.exerciseId !== exerciseId) last = counted ? set : null
  }
  const blocks: { sets: SetLog[]; rounds: boolean }[] = []
  for (const run of runs) {
    const rounds = headSets(run) === 1
    const earlier = blocks.find(
      (block) =>
        rounds && block.rounds && sameKg(block.sets[0]?.load ?? null, run[0]?.load ?? null),
    )
    if (earlier) earlier.sets.push(...run)
    else blocks.push({ sets: run, rounds })
  }
  return blocks.map((block) => block.sets)
}

const sameKg = (a: Load | null, b: Load | null): boolean => {
  const [x, y] = [loadKg(a), loadKg(b)]
  return x === null || y === null ? x === y : Math.abs(x - y) <= LOAD_EPSILON_KG
}

/** The middle set's reps, the lower of two, so one all-out set does not speak for the block. */
const middleReps = (block: readonly SetLog[]): number => {
  const reps = block.map((set) => set.reps ?? 0).sort((a, b) => a - b)
  return reps[Math.floor((reps.length - 1) / 2)] ?? 0
}

const distance = (reps: number, range: Reps): number =>
  Math.max(range.min - reps, reps - range.max, 0)

const kgOf = (block: readonly SetLog[]): number | null => loadKg(block[0]?.load ?? null)

/** How far apart two loads are, as a share of the heavier. */
function loadGap(a: number | null, b: number | null): number {
  if (a === null || b === null) return a === b ? 0 : 1
  return a === b ? 0 : Math.abs(a - b) / Math.max(a, b)
}

/**
 * What tells blocks apart, each weighed against a difference in load (0.1 is 10%). [H] Set so that
 * a missed or beaten set at loads 8% apart, and a load changed inside a block, both read right.
 */
const MATCH = {
  /** One rep outside an item's range. */
  rep: 0.1,
  /** An item whose load is not known: worse than 3 reps over at the load that is known. */
  unknownLoad: 0.32,
  /** One set more than an item asks for. */
  extraSet: 0.2,
  /** Reading a second load as the same item's work. */
  secondLoad: 0.15,
}

const headSets = (block: readonly SetLog[]): number =>
  block.filter((set) => set.side !== 'right').length

/** Above this many blocks each goes to its own nearest item: trying every match costs too much. */
const MOST_MATCHED = 8

/**
 * The item each block most likely belongs to: the match of all blocks at once that costs least.
 * One at a time, a miss on the light block would look like a poor day on the heavy one.
 */
function matchBlocks(
  blocks: readonly SetLog[][],
  loads: readonly ({ kg: number | null } | null)[],
  { ranges, targets }: Pick<RoutineSlot, 'ranges' | 'targets'>,
): { owners: number[]; costs: number[][]; extra: number } {
  const costs = blocks.map((block) =>
    ranges.map((range, index) => {
      const load = loads[index]
      return (
        (load ? loadGap(kgOf(block), load.kg) : MATCH.unknownLoad) +
        MATCH.rep * distance(middleReps(block), range)
      )
    }),
  )
  // Nearest item first, so a good match is found early and the rest is cut short.
  const nearest = costs.map((cost) =>
    ranges.map((_, index) => index).sort((a, b) => (cost[a] ?? 0) - (cost[b] ?? 0)),
  )
  const least = blocks.map((_, at) => costs[at]?.[nearest[at]?.[0] ?? 0] ?? 0)
  const rest = least.map((_, at) => least.slice(at).reduce((sum, cost) => sum + cost, 0))
  let best = { total: Infinity, owners: nearest.map((order) => order[0] ?? 0), extra: 0 }
  if (blocks.length > MOST_MATCHED) return { owners: best.owners, costs, extra: 0 }
  const owners: number[] = []
  const counts = ranges.map(() => 0)
  const firsts: (SetLog[] | undefined)[] = ranges.map(() => undefined)
  const place = (at: number, total: number, extra: number): void => {
    if (total + (rest[at] ?? 0) >= best.total - 1e-9) return
    const block = blocks[at]
    if (block === undefined) {
      best = { total, owners: [...owners], extra }
      return
    }
    for (const index of nearest[at] ?? []) {
      const first = firsts[index]
      const before = counts[index] ?? 0
      const over = (count: number) => Math.max(0, count - (targets[index] ?? 0))
      const more = over(before + headSets(block)) - over(before)
      const second = first
        ? MATCH.secondLoad + (loads[index] ? 0 : loadGap(kgOf(first), kgOf(block)))
        : 0
      owners[at] = index
      counts[index] = before + headSets(block)
      firsts[index] = first ?? block
      place(
        at + 1,
        total + (costs[at]?.[index] ?? 0) + second + MATCH.extraSet * more,
        extra + more,
      )
      counts[index] = before
      firsts[index] = first
    }
  }
  place(0, 0, 0)
  return { owners: best.owners, costs, extra: best.extra }
}

/**
 * The items that may own each block when nothing is known of their loads yet and every block seems
 * to be there: the harder the load, the fewer the reps it was planned for. Items with the same
 * range go in the order they were done.
 */
function itemsByHardness(
  blocks: readonly SetLog[][],
  ranges: readonly Reps[],
  assisted: boolean,
): number[] {
  const hardness = (block: SetLog[]) => (kgOf(block) ?? 0) * (assisted ? -1 : 1)
  const middle = (item: number) => (ranges[item]?.min ?? 0) + (ranges[item]?.max ?? 0)
  const items = ranges.map((_, item) => item).sort((a, b) => middle(a) - middle(b))
  const order = blocks
    .map((_, at) => at)
    .sort((a, b) => {
      const [x, y] = [blocks[a] ?? [], blocks[b] ?? []]
      return hardness(y) - hardness(x) || middleReps(x) - middleReps(y)
    })
  const owners: number[] = []
  for (let from = 0; from < items.length; ) {
    let to = from + 1
    while (to < items.length && middle(items[to] ?? 0) === middle(items[from] ?? 0)) to++
    const alike = order.slice(from, to).sort((a, b) => a - b)
    alike.forEach((at, i) => {
      owners[at] = items[from + i] ?? 0
    })
    from = to
  }
  return owners
}

/**
 * This item's sets in each session of a routine that has the exercise more than once. A logged set
 * does not say which item it was for, and blocks get skipped, reordered and edited away, so the
 * sessions are read in order and the blocks are matched to the items by last load, rep range and
 * number of sets (`matchBlocks`). After time off the last load is what the item would have restarted at.
 */
function repeatedSessions(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
  exercise: Exercise,
  register: Register,
): SuggestionWorkout[] {
  const { ranges } = slot
  const assisted = exercise.loadKind === 'assisted'
  const last: ({ kg: number | null; at: string } | null)[] = ranges.map(() => null)
  const expected = (index: number, now: string): { kg: number | null } | null => {
    const known = last[index]
    if (!known) return null
    const off = timeOff(daysBetween(known.at, now), register)
    if (off.kind === 'fresh') return null
    if (off.kind !== 'ease' || known.kg === null) return known
    return { kg: known.kg * (assisted ? 2 - off.percent / 100 : off.percent / 100) }
  }
  return withSets([...workouts].filter(isFinished).sort(compareWorkouts), (workout) => {
    const blocks = blocksOf(workout, item.exerciseId)
    const loads = ranges.map((_, index) => expected(index, workout.startedAt))
    const { owners, costs, extra } = matchBlocks(blocks, loads, slot)
    // Nothing known yet and a block for each item: the order of the loads says more than the reps,
    // unless the blocks together are no more than one item's sets.
    const together = new Set(owners).size < blocks.length && extra === 0
    const found =
      blocks.length === ranges.length && loads.every((load) => load === null) && !together
        ? itemsByHardness(blocks, ranges, assisted)
        : owners
    const owned = ranges.map((_, index) => blocks.filter((_, at) => found[at] === index))
    // Fewer blocks than items: one that fits a skipped item just as well counts for both.
    if (blocks.length < ranges.length)
      ranges.forEach((_, index) => {
        if (found.includes(index)) return
        owned[index] = blocks.filter((_, at) => {
          const cost = costs[at] ?? []
          return Math.abs((cost[index] ?? 0) - (cost[found[at] ?? 0] ?? 0)) < 1e-9
        })
      })
    owned.forEach((mine, index) => {
      if (mine.length === 0) return
      const kgs = mine.map(kgOf).filter((kg) => kg !== null)
      const kg = kgs.length === 0 ? null : assisted ? Math.min(...kgs) : Math.max(...kgs)
      last[index] = { kg, at: workout.startedAt }
    })
    return owned[slot.index]?.flat() ?? []
  })
}

/**
 * The sets that were the item's work when its routine has the exercise once: those at comparable
 * reps. Unless they make up the item's sets, harder sets that fell short of the range count too:
 * a failed working load must not leave its warm-ups or backoffs to go by.
 */
function loneSets(workout: SuggestionWorkout, item: SuggestionItem, exercise: Exercise): SetLog[] {
  const blocks = blocksOf(workout, item.exerciseId)
  const own = blocks.filter((block) => comparable(middleReps(block), item.reps))
  if (own.length === 0) return blocks.flat()
  const complete = own.some((block) => headSets(block) >= item.targetSets)
  const sign = exercise.loadKind === 'assisted' ? -1 : 1
  const hardness = (block: readonly SetLog[]) => sign * (kgOf(block) ?? 0)
  const working = Math.max(...own.map(hardness))
  return blocks
    .filter((block) => {
      if (own.includes(block)) return true
      if (sameKg(block[0]?.load ?? null, own[0]?.[0]?.load ?? null)) return true
      // A single far below the range is a test of strength, not a failed working set.
      const reps = middleReps(block)
      const attempt = headSets(block) > 1 || reps * 2 >= item.reps.min
      return !complete && attempt && hardness(block) >= working && reps < item.reps.min
    })
    .flat()
}

const withSets = (
  workouts: readonly SuggestionWorkout[],
  setsOf: (workout: SuggestionWorkout) => SetLog[],
): SuggestionWorkout[] =>
  workouts.flatMap((workout) => {
    const sets = isFinished(workout) ? setsOf(workout) : []
    return sets.length === 0 ? [] : [{ ...workout, sets }]
  })

function ownSessions(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
  exercise: Exercise,
  register: Register,
): SuggestionWorkout[] {
  if (slot.routineId === null) return []
  const mine = workouts.filter((workout) => workout.routineId === slot.routineId)
  return slot.ranges.length > 1
    ? repeatedSessions(mine, item, slot, exercise, register)
    : withSets(mine, (workout) => loneSets(workout, item, exercise))
}

const comparableSessions = (workouts: readonly SuggestionWorkout[], item: SuggestionItem) =>
  withSets(workouts, (workout) =>
    blocksOf(workout, item.exerciseId)
      .filter((block) => comparable(middleReps(block), item.reps))
      .flat(),
  )

/**
 * The sessions an item progresses from. Heavy fives and light twelves of one lift are different
 * work, so it reads its own sets in its own routine, or, before it has been trained there, any
 * sets at comparable reps. Neither: no history, because a load from other reps would mislead.
 */
function slotHistory(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
  exercise: Exercise,
  register: Register,
): SuggestionWorkout[] {
  const own = ownSessions(workouts, item, slot, exercise, register)
  if (own.length > 0) return own
  // In its own routine a repeated lift's sets are known to be the other item's.
  const elsewhere = (workout: SuggestionWorkout) =>
    slot.ranges.length === 1 || workout.routineId !== slot.routineId
  return comparableSessions(workouts.filter(elsewhere), item)
}

/**
 * Whole days since work like the item's was last done: its own sets, or any at comparable reps, on
 * any machine. Workouts dated after `now` do not count.
 */
function daysOff(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot | undefined,
  now: string,
  exercise: Exercise,
  register: Register,
): number {
  const past = workouts.filter((workout) => Date.parse(workout.startedAt) <= Date.parse(now))
  const sessions = [
    ...comparableSessions(past, item),
    ...(slot ? ownSessions(past, item, slot, exercise, register) : []),
  ]
  return sessions.length === 0
    ? 0
    : Math.min(...sessions.map((workout) => daysBetween(workout.startedAt, now)))
}

/** The prescription after time away from the lift (rule `time-off`). */
function afterTimeOff(
  next: NextTimeRecommendation,
  item: SuggestionItem,
  exercise: Exercise,
  days: number,
  register: Register,
): NextTimeRecommendation {
  const off = timeOff(days, register)
  if (off.kind === 'normal') return next
  // Without a rule (`none`) and in a pyramid the loads are the owner's own, so they stay.
  if (next.decision === 'no_history' || !('step' in item.progression)) return next
  const changed: Pick<NextTimeRecommendation, 'layoffDays' | 'ruleIds' | 'effort'> = {
    layoffDays: days,
    ruleIds: [...next.ruleIds, 'time-off'],
    effort: null,
  }
  const rule = item.progression
  const plan = (sets: number, reps: number) => ({
    targetReps: reps,
    targetSets: sets,
    setReps: flatSetReps(sets, reps).map((target, i) =>
      rule.kind === 'greyskull' && i === sets - 1 ? null : target,
    ),
    ...(next.cycle && { cycle: { sets } }),
  })
  if (off.kind === 'repeat') {
    if (next.decision !== 'increase_load') return next
    const top = rule.kind === 'double' || rule.kind === 'triple' ? item.reps.max : item.reps.min
    const sets = rule.kind === 'triple' ? (rule.maxSets ?? item.targetSets) : item.targetSets
    return { ...next, ...changed, ...plan(sets, top), decision: 'hold', load: next.previousLoad }
  }
  const start = {
    ...plan(item.targetSets, item.reps.min),
    consecutiveMisses: 0,
    reviewSuggested: false,
  }
  if (off.kind === 'fresh')
    return { ...next, ...changed, ...start, decision: 'no_history', load: null, showLine: false }
  const previous = next.previousLoad
  const restart = previous && restartLoad(previous, rule.step, off.percent, exercise, register)
  // A deload that was due anyway may be easier still.
  const load =
    restart && next.decision === 'deload' && next.load
      ? easierLoad(restart, next.load, exercise.loadKind)
      : restart
  const eased = previous !== null && load !== null && !sameKg(previous, load)
  return { ...next, ...changed, ...start, decision: eased ? 'deload' : 'hold', load }
}

/**
 * The progression recommendation: a load increase needs every prescribed set (both sides when
 * per-side) done at one load, each at the top of the range. How hard the last set was changes the
 * words, never the load. Applies to linear and double progression; Triple and Greyskull follow
 * their own rules (progression.ts).
 *
 * `context.slot` narrows the history to the item's own (`slotHistory`), and `context.now` eases
 * the load after time off. Without them all history counts and no time has passed.
 *
 * Step 3e: an item with a station reads only that exercise's sets at that station
 * (`machineHistory`); `loadMeans` is the meaning a set at the station is logged under, which
 * keeps the fallback to other machines from reading a load under another meaning.
 */
export function recommendNextTime(
  item: SuggestionItem,
  exercise: Exercise,
  allWorkouts: readonly SuggestionWorkout[],
  register: Register = REGISTER,
  loadMeans?: LoadMeans | null,
  context: { slot?: RoutineSlot; now?: string } = {},
): NextTimeRecommendation {
  const { slot, now } = context
  const history = machineHistory(allWorkouts, exercise, {
    stationId: item.stationId ?? null,
    loadMeans,
  })
  const workouts = slot
    ? slotHistory(history.workouts, item, slot, exercise, register)
    : history.workouts
  const base = recommendProgression(item, exercise, workouts, register)
  const ruleIds: RuleId[] = ['rep-ranges']
  if (item.progression.kind === 'double') ruleIds.push('double-progression')
  const result = (
    rec: ProgressionRecommendation,
    extra: Partial<Omit<NextTimeRecommendation, keyof ProgressionRecommendation>> = {},
  ): NextTimeRecommendation => {
    const next: NextTimeRecommendation = {
      ...rec,
      effort: null,
      reviewSuggested: false,
      ruleIds,
      showLine: true,
      machine: history.from,
      layoffDays: null,
      ...extra,
    }
    if (now === undefined) return next
    return afterTimeOff(
      next,
      item,
      exercise,
      daysOff(allWorkouts, item, slot, now, exercise, register),
      register,
    )
  }

  if (item.intensifier) {
    return result(
      {
        decision: base.decision === 'no_history' ? 'no_history' : 'hold',
        load: base.previousLoad,
        targetReps: item.reps.min,
        targetSets: item.targetSets,
        setReps: flatSetReps(item.targetSets, item.reps.min),
        consecutiveMisses: 0,
        previousLoad: base.previousLoad,
      },
      { showLine: false },
    )
  }
  if (base.decision === 'no_history' || item.progression.kind === 'none') {
    return result(base, { showLine: false })
  }
  // Triple and Greyskull carry their own cycle and deload; the checks below cover linear and double.
  if (item.progression.kind === 'triple' || item.progression.kind === 'greyskull') {
    ruleIds.push(`${item.progression.kind}-progression`)
    return result(base)
  }

  if (base.decision === 'deload') {
    ruleIds.push('deload-after-misses')
    return result(base)
  }
  if (base.decision === 'hold' && item.progression.deload === null) {
    const reviewSuggested =
      base.consecutiveMisses >= ruleValue('deload-after-misses', 'reviewAfterMisses', register)
    if (reviewSuggested) ruleIds.push('deload-after-misses')
    return result(base, { reviewSuggested })
  }
  if (base.decision !== 'increase_load') return result(base)

  const sets = lastSessionSets(workouts, item.exerciseId)
  const perSide = sets.some((set) => set.side === 'left' || set.side === 'right')
  const expectedRows = item.targetSets * (perSide ? 2 : 1)
  const top = item.progression.kind === 'double' ? item.reps.max : item.reps.min
  const firstKg = loadKg(sets[0]?.load ?? null)
  const oneLoad = sets.every((set) => {
    const kg = loadKg(set.load)
    return kg === null || firstKg === null
      ? kg === firstKg
      : Math.abs(kg - firstKg) <= LOAD_EPSILON_KG
  })
  const allTop = sets.every((set) => (set.reps ?? 0) >= top)
  const hold = (targetReps: number): ProgressionRecommendation => ({
    ...base,
    decision: 'hold',
    load: base.previousLoad,
    targetReps,
    setReps: flatSetReps(base.targetSets, targetReps),
  })

  if (sets.length < expectedRows || !oneLoad || !allTop) {
    const weakest = Math.min(...sets.map((set) => set.reps ?? 0))
    const targetReps =
      item.progression.kind === 'double' ? Math.min(top, weakest + 1) : item.reps.min
    return result(hold(targetReps))
  }

  ruleIds.push('effort-gate')
  const finalRir = sets[sets.length - 1]?.rir ?? null
  if (finalRir === null) return result(base, { effort: 'unknown' })
  const nearFailure = finalRir < ruleValue('effort-gate', 'minFinalRir', register)
  return result(base, { effort: nearFailure ? 'near_failure' : 'passed' })
}
