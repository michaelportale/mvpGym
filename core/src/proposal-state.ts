// Whether a waiting proposal may still be approved. A proposal is written against the data of one
// moment; this keeps what it would change (`before`) and compares it on approval. The phone and the
// server run the same check, so the app can say so before the owner answers.
import {
  CARDIO_INTENSITY_FIELDS,
  type TrainingRow,
  type TrainingTable,
} from './training-mutations.ts'

export const PROPOSAL_DAYS = 14

export const PROPOSAL_BLOCKED = {
  expired: `This was proposed more than ${PROPOSAL_DAYS} days ago, so it can no longer be approved. Ask for a new one.`,
  changed:
    'Your data changed after this was written, so it can no longer be approved. Ask for a new one.',
} as const

interface Rows {
  read(table: TrainingTable, id: string): TrainingRow | undefined
  list(table: TrainingTable): TrainingRow[]
}
type Change = { name: string; args: Record<string, unknown> }
/** What one change found in place of what it writes; null when there was nothing. */
export type Before = Record<string, unknown> | null

/** The table of the row a change patches or deletes by its id. */
const ROW_TABLE: Readonly<Partial<Record<string, TrainingTable>>> = {
  updateExercise: 'exercises',
  deleteExercise: 'exercises',
  updateRoutine: 'routines',
  deleteRoutine: 'routines',
  updateRoutineItem: 'routine_items',
  deleteRoutineItem: 'routine_items',
  updateWorkout: 'workouts',
  deleteWorkout: 'workouts',
  updateSet: 'sets',
  deleteSet: 'sets',
  updateSettings: 'settings',
  updatePlan: 'plan',
  editPlan: 'plan',
  updateStation: 'stations',
  deleteStation: 'stations',
  updateGym: 'gyms',
  deleteGym: 'gyms',
  updateGoal: 'goals',
  deleteGoal: 'goals',
  updateCardioSession: 'cardio_sessions',
  deleteCardioSession: 'cardio_sessions',
  deletePlanVersion: 'plan_versions',
  deleteSupplement: 'supplements',
}

/** The table of the one row per day a change writes or removes. */
const DAY_TABLE: Readonly<Partial<Record<string, TrainingTable>>> = {
  setWeighIn: 'weigh_ins',
  removeWeighIn: 'weigh_ins',
  setMeasurement: 'measurements',
  removeMeasurement: 'measurements',
  setNutritionDay: 'nutrition_days',
  clearNutritionDay: 'nutrition_days',
}

/** What goes with a deleted row. */
const CHILDREN: Readonly<Partial<Record<string, readonly [TrainingTable, string]>>> = {
  deleteRoutine: ['routine_items', 'routineId'],
  deleteWorkout: ['sets', 'workoutId'],
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const pick = (row: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, row[key] ?? null]))

/**
 * Left out of a kept row: heart-rate data, since a token may read a proposal but never that, and
 * an exercise's long text, which says nothing about whether to delete it.
 */
const HIDDEN: readonly string[] = ['id', 'instructions', 'images', ...CARDIO_INTENSITY_FIELDS]

const whole = (row: TrainingRow) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !HIDDEN.includes(key)))

function beforeOf(rows: Rows, { name, args }: Change): Before {
  const dayTable = DAY_TABLE[name]
  if (dayTable !== undefined) {
    const row = rows.list(dayTable).find((other) => other.day === args.day)
    return row === undefined ? null : whole(row)
  }
  if (name === 'setSupplementTick') {
    const day = rows.list('nutrition_days').find((other) => other.day === args.day)
    const ids = Array.isArray(day?.supplementIds) ? day.supplementIds : []
    return { taken: ids.includes(args.supplementId) }
  }
  if (name === 'setNutritionTarget') {
    const targets = rows.read('settings', String(args.id))?.nutritionTargets
    const day = isRecord(targets) ? targets[String(args.dayType)] : undefined
    return { value: isRecord(day) ? (day[String(args.field)] ?? null) : null }
  }
  const table = ROW_TABLE[name]
  const row = table && rows.read(table, String(args.id))
  if (!row) return null
  const { patch } = args
  if (!isRecord(patch)) {
    const [childTable, parent] = CHILDREN[name] ?? []
    if (childTable === undefined || parent === undefined) return whole(row)
    const children = rows.list(childTable).filter((child) => child[parent] === row.id)
    return { ...whole(row), [childTable]: children.map((child) => child.id).sort() }
  }
  const fields = pick(row, Object.keys(patch))
  if (name !== 'editPlan') return fields
  // editPlan writes single days, dates and muscles, so the rest of each map is not its business.
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      const edit = patch[key]
      const map = ['week', 'overrides', 'dayMarks', 'aims'].includes(key) && isRecord(edit)
      return [key, map ? pick(isRecord(value) ? value : {}, Object.keys(edit)) : value]
    }),
  )
}

/** What each change of a proposal finds in the data now, before any of them is applied. */
export function proposalBefore(rows: Rows, changes: readonly Change[]): Before[] {
  // Several changes may need one row or table; reading each once keeps a long proposal cheap.
  const lists = new Map<TrainingTable, TrainingRow[]>()
  const found = new Map<string, TrainingRow | undefined>()
  const once: Rows = {
    read(table, id) {
      const key = `${table}:${id}`
      if (!found.has(key)) found.set(key, rows.read(table, id))
      return found.get(key)
    },
    list(table) {
      const listed = lists.get(table) ?? rows.list(table)
      lists.set(table, listed)
      return listed
    },
  }
  return changes.map((change) => beforeOf(once, change))
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value

/** Fields only one side has are skipped: an older or newer build may not know them. */
function same(a: Before, b: Before): boolean {
  if (a === null || b === null) return a === b
  return Object.keys(a)
    .filter((key) => Object.hasOwn(b, key))
    .every((key) => JSON.stringify(sorted(a[key])) === JSON.stringify(sorted(b[key])))
}

/** Why a waiting proposal can no longer be approved, or null when it can. */
export function proposalBlocked(
  rows: Rows,
  proposal: {
    createdAt: string
    changes: readonly Change[]
    before: readonly Before[] | null
  },
  now: string,
): keyof typeof PROPOSAL_BLOCKED | null {
  if (Date.parse(now) - Date.parse(proposal.createdAt) > PROPOSAL_DAYS * 86_400_000)
    return 'expired'
  // One from before this was kept has nothing to compare with.
  const { before } = proposal
  if (before === null) return null
  const current = proposalBefore(rows, proposal.changes)
  return current.every((found, i) => same(before[i] ?? null, found)) ? null : 'changed'
}
