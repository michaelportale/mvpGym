// Goals (step 4d): the body-composition goal, the conditioning base and events, the profile
// answers and the daily targets they give. Every number shown comes from core (`goal-kinds.ts`,
// `energy.ts`, `goal-targets.ts`); this file only turns it into rows and words. Writes go through
// createGoal, updateGoal, deleteGoal and updateSettings.
import {
  BASE_KIND,
  BODY_KINDS,
  dayIndex,
  type EvidenceTag,
  fromKg,
  GOAL_KINDS,
  type Goal,
  type GoalKind,
  type GoalKindId,
  type GoalTargetsRead,
  goalKind,
  InvalidMutationError,
  LOSS_REFUSAL_TEXT,
  liveGoals,
  lossRefusalFromRows,
  offsetMinutesOf,
  type RowReader,
  type SyncEngine,
  settingsRow,
  statedKcal,
  targetsFromRows,
} from '@mvpgym/core'

export type { Goal }

/** How an evidence tag reads on screen. */
export const TAG_LABEL: Readonly<Record<EvidenceTag, string>> = {
  E: 'Evidence',
  O: 'Observed, not tested',
  H: 'Rule of thumb',
  F: 'Product fact',
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2027-04-18" as "18 Apr 2027". */
export function dayWords(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return `${date} ${MONTHS[(month ?? 1) - 1]} ${year}`
}

export function goalsOf(view: RowReader): Goal[] {
  return liveGoals(view)
}

const trim = (value: number) => String(Math.abs(value))

export function rateWords(rate: number): string {
  if (rate === 0) return 'Hold body weight'
  return `${rate < 0 ? 'Lose' : 'Gain'} ${trim(rate)}% of body weight a week`
}

function away(eventDate: string, today: string): string {
  const days = (dayIndex(eventDate) ?? 0) - (dayIndex(today) ?? 0)
  if (days < 0) return 'passed'
  if (days === 0) return 'today'
  if (days < 14) return `in ${days} ${days === 1 ? 'day' : 'days'}`
  return `in ${Math.floor(days / 7)} weeks`
}

export interface GoalLine {
  id: string
  title: string
  detail: string
  primary: boolean
}

/** Why a goal that loses weight is on hold for this person, or null. */
function pausedReason(view: RowReader, rate: number, today: string): string | null {
  const refusal = rate < 0 ? lossRefusalFromRows(view, today) : null
  return refusal === null || refusal === 'missing_details' ? null : LOSS_REFUSAL_TEXT[refusal]
}

/** The Goals list: the primary goal first, then body, base and events by date. */
export function goalLines(view: RowReader, today: string): GoalLine[] {
  return goalsOf(view).map((goal) => {
    const kind = goalKind(goal.kind)
    const name = kind?.name ?? goal.kind
    if (kind?.family === 'body') {
      const rate = goal.ratePctPerWeek ?? 0
      const paused = pausedReason(view, rate, today)
      return {
        id: goal.id,
        title: name,
        detail: paused === null ? rateWords(rate) : `Paused. ${paused}`,
        primary: goal.primary,
      }
    }
    if (kind?.family === 'base')
      return {
        id: goal.id,
        title: name,
        detail: `Up to ${goal.ceilingMiles} miles a week. A preference, not a safety limit.`,
        primary: goal.primary,
      }
    const date = goal.eventDate ?? ''
    return {
      id: goal.id,
      title: goal.name ?? name,
      detail: `${goal.name === null ? '' : `${name} · `}${dayWords(date)} · ${away(date, today)}`,
      primary: goal.primary,
    }
  })
}

/** True while no body goal is chosen: the goal is then to hold weight, and Goals says so. */
export function needsBodyGoal(view: RowReader): boolean {
  return !goalsOf(view).some((goal) => goalKind(goal.kind)?.family === 'body')
}

/**
 * The kinds "Add goal" offers: every event, and the body and base kinds while their slot is free.
 * The first is preselected, so losing goes last for someone who gets no loss target.
 */
export function addableKinds(view: RowReader, today: string): GoalKind[] {
  const taken = new Set(goalsOf(view).map((goal) => goalKind(goal.kind)?.family))
  const last = (kind: GoalKind) =>
    Number(kind.id === 'lose' && pausedReason(view, -1, today) !== null)
  return GOAL_KINDS.filter((kind) => kind.family === 'event' || !taken.has(kind.family)).sort(
    (a, b) => last(a) - last(b),
  )
}

/** The kinds a goal being edited may change to: its own family. */
export function siblingKinds(kind: GoalKindId): GoalKind[] {
  const family = goalKind(kind)?.family
  return GOAL_KINDS.filter((other) => other.family === family)
}

/** The weekly rates a body kind offers, mildest first. */
export function rateChoices(kind: GoalKindId): number[] {
  const body = BODY_KINDS.find(({ id }) => id === kind)
  if (!body) return []
  const steps: number[] = []
  for (let rate = body.rate.min; rate <= body.rate.max + 1e-9; rate += 0.25)
    steps.push(Math.round(rate * 100) / 100)
  if (body.id === 'maintain') return [0]
  return body.rate.max <= 0 ? steps.reverse() : steps
}

/** The weekly ceilings the base offers, up to the registry's limit. */
export const CEILING_CHOICES: readonly number[] = [15, 20, 25, 30, 35].filter(
  (miles) => miles <= BASE_KIND.ceilingMiles.max,
)

export interface GoalForm {
  kind: GoalKindId
  rate: number
  ceilingMiles: number
  eventDate: string
  name: string
  primary: boolean
}

export function blankGoal(kind: GoalKindId): GoalForm {
  const body = BODY_KINDS.find(({ id }) => id === kind)
  return {
    kind,
    rate: body?.rate.default ?? 0,
    ceilingMiles: BASE_KIND.ceilingMiles.default,
    eventDate: '',
    name: '',
    primary: false,
  }
}

export function goalForm(goal: Goal): GoalForm {
  return {
    ...blankGoal(goal.kind),
    ...(goal.ratePctPerWeek === null ? {} : { rate: goal.ratePctPerWeek }),
    ...(goal.ceilingMiles === null ? {} : { ceilingMiles: goal.ceilingMiles }),
    eventDate: goal.eventDate ?? '',
    name: goal.name ?? '',
    primary: goal.primary,
  }
}

/** A form whose kind changed keeps a rate only if the new kind offers it. */
export function withKind(form: GoalForm, kind: GoalKindId): GoalForm {
  const choices = rateChoices(kind)
  const rate = choices.includes(form.rate) ? form.rate : blankGoal(kind).rate
  return { ...form, kind, rate }
}

const isRealDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && dayIndex(text) !== null

export function checkGoal(form: GoalForm): { eventDate?: string; name?: string } {
  const errors: { eventDate?: string; name?: string } = {}
  if (goalKind(form.kind)?.family !== 'event') return errors
  if (!isRealDay(form.eventDate.trim())) errors.eventDate = 'Enter the date as YYYY-MM-DD.'
  if (form.name.trim().length > 80) errors.name = 'Keep the name to 80 characters.'
  return errors
}

type Write =
  | { status: 'saved'; id: string }
  | { status: 'invalid'; errors: ReturnType<typeof checkGoal> }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

function fieldsOf(form: GoalForm) {
  const family = goalKind(form.kind)?.family
  return {
    kind: form.kind,
    primary: form.primary,
    ratePctPerWeek: family === 'body' ? form.rate : null,
    ceilingMiles: family === 'base' ? form.ceilingMiles : null,
    eventDate: family === 'event' ? form.eventDate.trim() : null,
    name: family === 'event' && form.name.trim() !== '' ? form.name.trim() : null,
  }
}

export function saveGoal(
  engine: SyncEngine,
  form: GoalForm,
  editingId: string | null,
  deps: { newId: () => string },
  /** The form as the edit screen first showed it; absent, every field is sent. */
  opened?: GoalForm,
): Write {
  const errors = checkGoal(form)
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors }
  try {
    if (editingId === null) {
      const id = deps.newId()
      engine.mutate('createGoal', { id, ...fieldsOf(form) })
      return { status: 'saved', id }
    }
    // Only what this edit changed since the screen `opened` is sent: a screen opened before
    // another change (the main-goal flag moving to another goal, an edit on another device) must
    // not write its old values back.
    const before = opened === undefined ? null : fieldsOf(opened)
    const patch = Object.fromEntries(
      Object.entries(fieldsOf(form)).filter(
        ([field, value]) => before === null || before[field as keyof typeof before] !== value,
      ),
    )
    if (Object.keys(patch).length > 0) engine.mutate('updateGoal', { id: editingId, patch })
    return { status: 'saved', id: editingId }
  } catch (error) {
    if (error instanceof InvalidMutationError) return { status: 'refused', reason: error.message }
    if ((error as { code?: string }).code === 'goal_exists')
      return {
        status: 'refused',
        reason: 'You already have a goal of that kind. Edit that one instead.',
      }
    return { status: 'failed', error }
  }
}

export function deleteGoal(
  engine: SyncEngine,
  id: string,
): { status: 'saved' } | { status: 'failed'; error: unknown } {
  try {
    engine.mutate('deleteGoal', { id })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

export interface ProfileForm {
  sex: 'female' | 'male' | null
  birthYear: string
  heightCm: string
  maxHr: string
  injuryLast12Months: boolean | null
  restartingRunning: boolean | null
  /** The owner wants no weight-loss targets. The reason is never asked for. */
  noLossTargets: boolean
}

function settingsOf(view: RowReader) {
  const row = view.list('settings')[0]
  return row ? settingsRow.parse(row) : null
}

const text = (value: number | null) => (value === null ? '' : String(value))

export function profileForm(view: RowReader): ProfileForm {
  const settings = settingsOf(view)
  const profile = settings?.profile
  return {
    sex: profile?.sex ?? null,
    birthYear: text(profile?.birthYear ?? null),
    heightCm: text(profile?.heightCm ?? null),
    maxHr: text(profile?.maxHr ?? null),
    injuryLast12Months: profile?.injuryLast12Months ?? null,
    restartingRunning: profile?.restartingRunning ?? null,
    noLossTargets: settings?.noLossTargets ?? false,
  }
}

const numberOf = (typed: string): number | null => {
  const value = Number(typed.trim().replace(',', '.'))
  return typed.trim() === '' || !Number.isFinite(value) ? null : value
}

type ProfileErrors = { birthYear?: string; heightCm?: string; maxHr?: string }

/** Blank fields are allowed (unanswered); a typed value must be one a person can have. */
export function checkProfile(form: ProfileForm, today: string): ProfileErrors {
  const errors: ProfileErrors = {}
  const year = numberOf(form.birthYear)
  const thisYear = Number(today.slice(0, 4))
  if (
    form.birthYear.trim() !== '' &&
    (year === null || !Number.isInteger(year) || year < 1900 || year > thisYear - 10)
  )
    errors.birthYear = 'Enter the year you were born.'
  const height = numberOf(form.heightCm)
  if (form.heightCm.trim() !== '' && (height === null || height < 100 || height > 250))
    errors.heightCm = 'Enter your height in centimetres (100 to 250).'
  const maxHr = numberOf(form.maxHr)
  if (
    form.maxHr.trim() !== '' &&
    (maxHr === null || !Number.isInteger(maxHr) || maxHr < 100 || maxHr > 230)
  )
    errors.maxHr = 'Enter a measured maximum between 100 and 230, or leave it blank.'
  return errors
}

/**
 * Saves the answers. The profile is one settings field, so the whole of it is written: fields
 * the form did not change since it was `opened` keep what is stored now, not what the screen
 * first showed. Two devices answering different questions while one is offline can still lose
 * one answer (the later push wins); it is asked again.
 */
export function saveProfile(
  engine: SyncEngine,
  form: ProfileForm,
  today: string,
  opened: ProfileForm,
):
  | { status: 'saved' }
  | { status: 'invalid'; errors: ProfileErrors }
  | { status: 'failed'; error: unknown } {
  const errors = checkProfile(form, today)
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors }
  try {
    const settings = settingsOf(engine.view())
    if (settings === null) throw new RangeError('no settings row')
    const typed = {
      sex: form.sex,
      birthYear: numberOf(form.birthYear),
      heightCm: numberOf(form.heightCm),
      maxHr: numberOf(form.maxHr),
      injuryLast12Months: form.injuryLast12Months,
      restartingRunning: form.restartingRunning,
    }
    const profile = Object.fromEntries(
      (Object.keys(typed) as (keyof typeof typed)[]).map((field) => [
        field,
        form[field] === opened[field] ? settings.profile[field] : typed[field],
      ]),
    )
    const { noLossTargets } = form
    // On its own: a server that does not know the switch yet then still takes the profile.
    if (noLossTargets !== opened.noLossTargets)
      engine.mutate('updateSettings', { id: settings.id, patch: { noLossTargets } })
    engine.mutate('updateSettings', { id: settings.id, patch: { profile } })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/** The targets read at a device time (an ISO stamp carrying the local offset). */
export function targetsAt(view: RowReader, nowIso: string): GoalTargetsRead {
  return targetsFromRows(view, Date.parse(nowIso), offsetMinutesOf(nowIso) ?? 0)
}

export interface TargetLines {
  /** The daily calories, or null when there is no target yet. */
  headline: string | null
  lines: string[]
  /** Each estimate's band and caveat, from core. */
  notes: string[]
}

export function targetLines(read: GoalTargetsRead, unit: 'kg' | 'lb'): TargetLines {
  const { energy } = read
  const { targets, tdee } = energy
  const lines: string[] = []
  if (targets) {
    lines.push(
      `Protein ${targets.proteinG} g (${targets.proteinGPerKg} g per kg)`,
      `Carbohydrate at least ${targets.carbsFloorG} g on training days`,
    )
  }
  if (tdee) {
    lines.push(`Estimated spending ${tdee.kcal} kcal a day, likely ${tdee.low} to ${tdee.high}`)
    if (energy.weightKg !== null && energy.weightDay !== null) {
      const weight = Math.round(fromKg(energy.weightKg, unit) * 10) / 10
      lines.push(
        `Based on a weight of ${weight} ${unit} (7-day average to ${dayWords(energy.weightDay)})`,
      )
    }
    lines.push(
      energy.observedRatePct === null
        ? 'Weekly change: not enough weigh-ins yet (two in each of two weeks)'
        : `Weekly change: ${energy.observedRatePct > 0 ? '+' : ''}${energy.observedRatePct}% of body weight`,
    )
  }
  return {
    headline: targets ? `${targets.kcal} kcal a day` : null,
    lines,
    notes: read.notes,
  }
}

/**
 * Calories copied into Nutrition outlive the goal they came from, and look the same there as ones
 * typed in, so the owner is told of them rather than having them cleared.
 */
export function copiedTargetNote(view: RowReader, read: GoalTargetsRead): string | null {
  const { refused } = read.energy
  if (refused === null || refused === 'missing_details' || refused === 'low_estimate') return null
  const targets = settingsOf(view)?.nutritionTargets
  const kcal = statedKcal(targets?.training.kcal ?? null) ?? statedKcal(targets?.rest.kcal ?? null)
  return kcal === null
    ? null
    : `Nutrition still has a target of ${kcal} kcal. If it was for losing weight, clear it there.`
}

/** Today's one-row summary of the goal and its targets. */
export function todayGoalsLine(view: RowReader, nowIso: string): { title: string; detail: string } {
  const read = targetsAt(view, nowIso)
  const title = `Goals · ${goalKind(read.bodyGoal.kind)?.name ?? ''}`
  const { targets } = read.energy
  if (read.energy.refused !== null) return { title, detail: 'No calorie target, see Goals' }
  if (targets === null) return { title, detail: 'Add your details and a weigh-in to get targets' }
  return {
    title,
    detail: `${targets.kcal} kcal · ${targets.proteinG} g protein · estimate, see Goals`,
  }
}

/** Copies the calorie and protein targets into both day types, leaving fibre as it is. */
export function applyTargets(
  engine: SyncEngine,
  read: GoalTargetsRead,
): { status: 'saved' } | { status: 'refused' } | { status: 'failed'; error: unknown } {
  const { targets } = read.energy
  if (targets === null) return { status: 'refused' }
  try {
    const settings = settingsOf(engine.view())
    if (settings === null) throw new RangeError('no settings row')
    const day = (current: { fiberG: number | null }) => ({
      kcal: targets.kcal,
      proteinG: targets.proteinG,
      fiberG: current.fiberG,
    })
    engine.mutate('updateSettings', {
      id: settings.id,
      patch: {
        nutritionTargets: {
          training: day(settings.nutritionTargets.training),
          rest: day(settings.nutritionTargets.rest),
        },
      },
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
