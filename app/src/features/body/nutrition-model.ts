// Nutrition (A10): the day entry, today card, supplements, targets, this week and the last 14
// days. Every rule comes from core (parseNutrient, isLogged, weekSummary, guessDayType,
// supplementNameError); every write is a nutrition:write mutation.
import {
  convert,
  type DayTargets,
  type DayType,
  dayFromIndex,
  dayIndex,
  guessDayType,
  InvalidMutationError,
  isEntryDay,
  isLogged,
  MAX_GRAMS,
  MAX_KCAL,
  NUTRIENT_FIELDS,
  type NutrientField,
  type NutritionDay,
  nutritionDayRow,
  parseNutrient,
  type RowReader,
  roundToIncrement,
  type SyncEngine,
  settingsRow,
  statedKcal,
  supplementNameError,
  supplementRow,
  type Unit,
  weekSummary,
} from '@mvpgym/core'
import { shortDate } from '../today/adjust-model.ts'
import { workoutsOf } from '../train/session-model.ts'

export const MAX_NOTE = 500
export const HISTORY_DAYS = 14
const DASH = '—'

export const NUTRIENT_LABEL: Record<NutrientField, string> = {
  kcal: 'Calories',
  proteinG: 'Protein',
  carbsG: 'Carbs',
  fatG: 'Fat',
  fiberG: 'Fiber',
}
export const DAY_TYPE_TEXT: Record<DayType, string> = {
  training: 'Training day',
  rest: 'Rest day',
}
type TargetField = keyof DayTargets

export type NutritionWrite =
  | { status: 'saved' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

function write(fn: () => void): NutritionWrite {
  try {
    fn()
    return { status: 'saved' }
  } catch (error) {
    if (error instanceof InvalidMutationError) return refused(error.message)
    return { status: 'failed', error }
  }
}

const refused = (reason: string): NutritionWrite => ({ status: 'refused', reason })

function settingsOf(view: RowReader) {
  const row = view.list('settings')[0]
  return row === undefined ? null : settingsRow.parse(row)
}

function dayRows(view: RowReader) {
  return view.list('nutrition_days').map((r) => nutritionDayRow.parse(r))
}

function rowOn(view: RowReader, day: string) {
  return dayRows(view).find((r) => r.day === day) ?? null
}

/** "2100 kcal", "150 g". */
export function amountText(field: NutrientField, value: number): string {
  return field === 'kcal' ? `${value} kcal` : `${value} g`
}

function boundsText(field: NutrientField): string {
  return field === 'kcal'
    ? `calories, 0 to ${MAX_KCAL}`
    : `${NUTRIENT_LABEL[field].toLowerCase()} in grams, 0 to ${MAX_GRAMS}`
}

function dayTypeOf(view: RowReader, day: string): DayType {
  return rowOn(view, day)?.dayType ?? guessDayType(day, workoutsOf(view))
}

export interface TodayRow {
  field: NutrientField
  label: string
  value: string
  /** "of 160 g" when today's day type has that target, else null. */
  target: string | null
}

export interface TodayCard {
  dayType: DayType
  typeText: string
  empty: string | null
  /** "2100 kcal", or "2100 of 2500 kcal" with a target. */
  headline: string | null
  rows: TodayRow[]
  action: 'Log' | 'Edit'
}

export function todayCard(view: RowReader, today: string): TodayCard {
  const row = rowOn(view, today)
  const dayType = dayTypeOf(view, today)
  const base = { dayType, typeText: DAY_TYPE_TEXT[dayType] }
  if (row === null || !isLogged(row) || row.totals === null) {
    return { ...base, empty: 'Not logged today', headline: null, rows: [], action: 'Log' }
  }
  const totals = row.totals
  const targets = settingsOf(view)?.nutritionTargets[dayType]
  const targetOf = (field: NutrientField) =>
    field === 'kcal' || field === 'proteinG' || field === 'fiberG'
      ? (targets?.[field] ?? null)
      : null
  const kcalTarget = statedKcal(targetOf('kcal'))
  return {
    ...base,
    empty: null,
    headline: kcalTarget === null ? `${totals.kcal} kcal` : `${totals.kcal} of ${kcalTarget} kcal`,
    rows: NUTRIENT_FIELDS.filter((f) => f !== 'kcal').map((field) => {
      const target = targetOf(field)
      return {
        field,
        label: NUTRIENT_LABEL[field],
        value: amountText(field, totals[field]),
        target: target === null ? null : `of ${amountText(field, target)}`,
      }
    }),
    action: 'Edit',
  }
}

/** One line for the Today screen: "Not logged today", or calories then protein. */
export function todaySummary(card: TodayCard): string {
  if (card.headline === null) return card.empty ?? 'Not logged today'
  const protein = card.rows.find((row) => row.field === 'proteinG')
  if (protein === undefined) return card.headline
  const target = protein.target === null ? '' : ` ${protein.target}`
  return `${card.headline} · ${protein.label} ${protein.value}${target}`
}

export interface DayDraft {
  day: string
  dayType: DayType
  /** Typed text per nutrient. */
  fields: Record<NutrientField, string>
  note: string
}

/** The sheet's starting values: the day's entry, or blanks with a guessed day type. */
export function draftFor(view: RowReader, day: string): DayDraft {
  const row = rowOn(view, day)
  const totals = row?.totals ?? null
  return {
    day,
    dayType: dayTypeOf(view, day),
    fields: Object.fromEntries(
      NUTRIENT_FIELDS.map((f) => [f, totals === null ? '' : String(totals[f])]),
    ) as Record<NutrientField, string>,
    note: row?.note ?? '',
  }
}

/** Saves a day's five totals, type and note; the day's supplement ticks are kept. */
export function saveDay(
  engine: SyncEngine,
  draft: DayDraft,
  ctx: { today: string },
  deps: { newId: () => string },
): NutritionWrite {
  if (!isEntryDay(draft.day, ctx.today)) return refused('Pick today or an earlier day.')
  const totals: Partial<Record<NutrientField, number>> = {}
  for (const field of NUTRIENT_FIELDS) {
    const value = parseNutrient(draft.fields[field], field)
    if (value === null) return refused(`Enter ${boundsText(field)}.`)
    totals[field] = value
  }
  const note = draft.note.trim()
  if (note.length > MAX_NOTE) return refused(`Keep the note to ${MAX_NOTE} characters.`)
  return write(() =>
    engine.mutate('setNutritionDay', {
      id: deps.newId(),
      day: draft.day,
      totals,
      dayType: draft.dayType,
      note: note === '' ? null : note,
    }),
  )
}

/** Removes the day's totals and note; its supplement ticks stay. */
export function clearDay(engine: SyncEngine, day: string): NutritionWrite {
  return write(() => engine.mutate('clearNutritionDay', { day }))
}

export interface SupplementLine {
  id: string
  name: string
  taken: boolean
}

/** Live supplements plus any removed one ticked on that day (it keeps its name there). */
export function supplementsFor(view: RowReader, day: string): SupplementLine[] {
  const ticked = new Set(rowOn(view, day)?.supplementIds ?? [])
  const live = view.list('supplements').map((r) => supplementRow.parse(r))
  const liveIds = new Set(live.map((s) => s.id))
  const archived = [...ticked]
    .filter((id) => !liveIds.has(id))
    .map((id) => view.readArchived('supplements', id))
    .filter((r) => r !== undefined)
    .map((r) => supplementRow.parse(r))
  return [...live, ...archived]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => ({ id: s.id, name: s.name, taken: ticked.has(s.id) }))
}

export function tickSupplement(
  engine: SyncEngine,
  day: string,
  supplementId: string,
  taken: boolean,
  deps: { newId: () => string },
): NutritionWrite {
  return write(() =>
    engine.mutate('setSupplementTick', { id: deps.newId(), day, supplementId, taken }),
  )
}

export function addSupplement(
  engine: SyncEngine,
  name: string,
  deps: { newId: () => string },
): NutritionWrite {
  const live = engine
    .view()
    .list('supplements')
    .map((r) => supplementRow.parse(r))
  const invalid = supplementNameError(name, live)
  if (invalid !== null) return refused(invalid)
  return write(() => engine.mutate('createSupplement', { id: deps.newId(), name: name.trim() }))
}

/** Removes it from the list; past ticks keep its name. */
export function removeSupplement(engine: SyncEngine, id: string): NutritionWrite {
  return write(() => engine.mutate('deleteSupplement', { id }))
}

export const TARGET_FIELDS: readonly TargetField[] = ['kcal', 'proteinG', 'fiberG']

/** The targets as editable text ("" when unset), per day type. */
export function targetDrafts(view: RowReader): Record<DayType, Record<TargetField, string>> {
  const targets = settingsOf(view)?.nutritionTargets
  const text = (type: DayType, field: TargetField) => {
    const value = targets?.[type][field] ?? null
    return String((field === 'kcal' ? statedKcal(value) : value) ?? '')
  }
  const of = (type: DayType) =>
    Object.fromEntries(TARGET_FIELDS.map((f) => [f, text(type, f)])) as Record<TargetField, string>
  return { training: of('training'), rest: of('rest') }
}

/** Sets (or, blank, clears) one target; other targets are untouched. */
export function saveTarget(
  engine: SyncEngine,
  dayType: DayType,
  field: TargetField,
  typed: string,
): NutritionWrite {
  const settings = settingsOf(engine.view())
  if (settings === null) return refused('Your settings arrive with the first sync.')
  const blank = typed.trim() === ''
  const value = blank ? null : parseNutrient(typed, field)
  if (!blank && value === null) return refused(`Enter ${boundsText(field)}, or leave it blank.`)
  return write(() =>
    engine.mutate('setNutritionTarget', { id: settings.id, dayType, field, value }),
  )
}

/**
 * Saves one target from the targets sheet only when the user changed it since the sheet opened
 * (`opened` is the sheet's starting draft). An untouched field writes nothing, so a target that
 * changed meanwhile (a sync or an agent) is never overwritten by a stale draft.
 */
export function saveTargetEdit(
  engine: SyncEngine,
  opened: Record<DayType, Record<TargetField, string>>,
  typed: Record<DayType, Record<TargetField, string>>,
  dayType: DayType,
  field: TargetField,
): NutritionWrite | { status: 'unchanged' } {
  if (typed[dayType][field].trim() === opened[dayType][field].trim()) return { status: 'unchanged' }
  return saveTarget(engine, dayType, field, typed[dayType][field])
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayMonth = (day: string) =>
  `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ''}`

function addDays(day: string, n: number): string {
  const index = dayIndex(day)
  if (index === null) throw new RangeError(`invalid day: ${day}`)
  return dayFromIndex(index + n)
}

const round1 = (n: number) => roundToIncrement(n, 0.1)

export interface WeekCard {
  title: string
  logged: string
  rows: { label: string; value: string; target: string | null }[]
  protein: string
  weighIn: string
  canGoForward: boolean
}

/** This week (weeksBack 0) or an earlier one; dashes stand in for anything with no data. */
export function weekCard(view: RowReader, options: { today: string; weeksBack: number }): WeekCard {
  const settings = settingsOf(view)
  const unit: Unit = settings?.unit ?? 'kg'
  const targets = settings?.nutritionTargets ?? {
    training: { kcal: null, proteinG: null, fiberG: null },
    rest: { kcal: null, proteinG: null, fiberG: null },
  }
  const days: NutritionDay[] = dayRows(view)
  const weighIns = view.list('weigh_ins').map((r) => ({
    day: r.day as string,
    load: r.load as { value: number; unit: Unit },
  }))
  const summary = weekSummary(days, targets, weighIns, {
    weekStart: settings?.weekStart ?? 'monday',
    day: addDays(options.today, -7 * options.weeksBack),
  })
  const targetOf = (field: NutrientField) =>
    field === 'kcal' || field === 'proteinG' || field === 'fiberG' ? summary.targets[field] : null
  const rows = NUTRIENT_FIELDS.map((field) => {
    const average = summary.averages?.[field]
    const target = targetOf(field)
    const shown = (n: number) => amountText(field, field === 'kcal' ? Math.round(n) : round1(n))
    return {
      label: NUTRIENT_LABEL[field],
      value: average === undefined ? DASH : shown(average),
      target: average === undefined || target === null ? null : `of ${shown(target)}`,
    }
  })
  let weighIn = DASH
  if (summary.weighIn !== null) {
    const average = round1(convert(summary.weighIn.averageKg, 'kg', unit))
    const change = summary.weighIn.changeKg
    const changeText =
      change === null
        ? ''
        : ` · ${change < 0 ? '−' : '+'}${round1(Math.abs(convert(change, 'kg', unit)))} ${unit} from the last week with weigh-ins`
    weighIn = `${average} ${unit} average${changeText}`
  }
  return {
    title: `${dayMonth(summary.start)} – ${dayMonth(summary.end)}`,
    logged: `${summary.loggedDays} of 7 days logged`,
    rows,
    protein:
      summary.proteinTargetDays === 0
        ? DASH
        : `Protein target hit on ${summary.proteinHits} of ${summary.proteinTargetDays} days`,
    weighIn,
    canGoForward: options.weeksBack > 0,
  }
}

export interface HistoryDay {
  day: string
  date: string
  summary: string
  canClear: boolean
}

/** The last 14 days, today first; Clear only where a day is logged. */
export function last14(view: RowReader, today: string): HistoryDay[] {
  const rows = new Map(dayRows(view).map((r) => [r.day, r]))
  return Array.from({ length: HISTORY_DAYS }, (_, back) => {
    const day = addDays(today, -back)
    const row = rows.get(day)
    const logged = row !== undefined && row.totals !== null && isLogged(row)
    return {
      day,
      date: back === 0 ? 'Today' : shortDate(day),
      summary:
        logged && row.totals !== null
          ? `${row.totals.kcal} kcal · ${row.totals.proteinG} g protein`
          : 'Not logged',
      canClear: logged,
    }
  })
}
