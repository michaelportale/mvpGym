// Cardio (step 5d): the list of sessions, one session's lines, and the gym cardio log. Sessions
// come from Apple Health (features/health/cardio-import.ts) or are logged here on a machine.
// Calories are only ever the ACSM estimate from the settings entered; a machine's display and a
// wearable's number are never used.
import {
  acsmNetKcal,
  type CalorieEstimate,
  type CardioMachine,
  type CardioSport,
  cardioSessionRow,
  isoAtOffset,
  type MachineSettings,
  type RowReader,
  type SyncEngine,
  treadmillGait,
  type Unit,
} from '@mvpgym/core'
import { dayWords } from '../goals/goals-model.ts'

export type CardioSession = ReturnType<typeof cardioSessionRow.parse>

const KM_PER_MILE = 1.609344
/** Below this share of the session, counted zone times are said to be too low. [H] */
const ZONE_COVERAGE_MIN = 0.9
export const SPORT_NAME: Readonly<Record<CardioSport, string>> = {
  run: 'Run',
  walk: 'Walk',
  ride: 'Ride',
  swim: 'Swim',
  stairs: 'Stair climber',
  other: 'Cardio',
}
export const MACHINE_NAME: Readonly<Record<CardioMachine, string>> = {
  treadmill: 'Treadmill',
  bike: 'Bike',
  stairs: 'Stair climber',
}
export const MACHINES = ['treadmill', 'bike', 'stairs'] as const satisfies readonly CardioMachine[]

/** Sessions, newest first. A row this build cannot read is left out. */
export function cardioOf(view: RowReader): CardioSession[] {
  return view
    .list('cardio_sessions')
    .flatMap((row) => {
      const parsed = cardioSessionRow.safeParse(row)
      return parsed.success ? [parsed.data] : []
    })
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

/** Kilometres for a kg account, miles for a lb account. */
const distanceUnit = (unit: Unit) => (unit === 'kg' ? 'km' : 'mi')
const inUnit = (metres: number, unit: Unit) => metres / 1000 / (unit === 'kg' ? 1 : KM_PER_MILE)

export function distanceWords(metres: number, unit: Unit): string {
  return `${inUnit(metres, unit).toFixed(1)} ${distanceUnit(unit)}`
}

export function durationWords(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/** Minutes and seconds per kilometre or mile. */
function paceWords(session: CardioSession, unit: Unit): string | null {
  if (session.distanceM === null || session.sport === 'ride' || session.sport === 'swim')
    return null
  const seconds = Math.round(session.durationS / inUnit(session.distanceM, unit))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} /${distanceUnit(unit)}`
}

function nameOf(session: CardioSession): string {
  const sport = SPORT_NAME[session.sport]
  if (session.machine === null || session.machine === 'stairs') return sport
  return `${MACHINE_NAME[session.machine]} ${sport.toLowerCase()}`
}

export interface CardioRow {
  id: string
  title: string
  detail: string
}

export function cardioRows(view: RowReader, unit: Unit): CardioRow[] {
  return cardioOf(view).map((session) => {
    const time = durationWords(session.durationS)
    const far = session.distanceM !== null
    const detail = [
      dayWords(session.startedAt.slice(0, 10)),
      ...(far ? [time] : []),
      ...[paceWords(session, unit)].filter((pace) => pace !== null),
      ...(session.avgHr === null ? [] : [`avg ${session.avgHr} bpm`]),
    ]
    return {
      id: session.id,
      title: `${nameOf(session)} · ${far ? distanceWords(session.distanceM ?? 0, unit) : time}`,
      detail: detail.join(' · '),
    }
  })
}

const speedWords = (kph: number, unit: Unit) =>
  unit === 'kg'
    ? `${Math.round(kph * 10) / 10} km/h`
    : `${Math.round((kph / KM_PER_MILE) * 10) / 10} mph`

function settingsWords(session: CardioSession, unit: Unit): string | null {
  if (session.machine === null) return null
  const parts = [
    ...(session.speedKph === null ? [] : [`at ${speedWords(session.speedKph, unit)}`]),
    ...(session.gradePct === null ? [] : [`${session.gradePct}% incline`]),
    ...(session.watts === null ? [] : [`at ${session.watts} W`]),
    ...(session.level === null ? [] : [`level ${session.level}`]),
  ]
  return parts.length === 0
    ? MACHINE_NAME[session.machine]
    : `${MACHINE_NAME[session.machine]} ${parts.join(', ')}`
}

/** The settings of a stored machine session, for the equations (weight does not change a reason). */
function settingsOf(session: CardioSession, weightKg: number): MachineSettings | null {
  const minutes = session.durationS / 60
  if (session.machine === 'treadmill')
    return session.speedKph === null
      ? null
      : {
          machine: 'treadmill',
          speedKph: session.speedKph,
          gradePct: session.gradePct ?? 0,
          minutes,
          weightKg,
        }
  if (session.machine === 'bike')
    return { machine: 'bike', watts: session.watts, minutes, weightKg }
  return session.machine === 'stairs' ? { machine: 'stairs', minutes, weightKg } : null
}

function zoneWords(zoneS: readonly number[]): string | null {
  const parts = zoneS.flatMap((seconds, zone) =>
    seconds >= 30 ? [`zone ${zone} ${Math.round(seconds / 60)} min`] : [],
  )
  return parts.length === 0 ? null : `Time in zones: ${parts.join(', ')}`
}

/** Everything known about one session, one fact a line. Says so when a thing is not known. */
export function sessionLines(session: CardioSession, unit: Unit): string[] {
  const lines = [
    `${dayWords(session.startedAt.slice(0, 10))} at ${session.startedAt.slice(11, 16)}`,
    `Time ${durationWords(session.durationS)}`,
  ]
  if (session.distanceM !== null) {
    const pace = paceWords(session, unit)
    lines.push(
      `Distance ${distanceWords(session.distanceM, unit)}${pace === null ? '' : `, pace ${pace}`}`,
    )
  }
  const settings = settingsWords(session, unit)
  if (settings !== null) lines.push(settings)
  if (session.avgHr !== null || session.maxHr !== null)
    lines.push(
      `Heart rate: ${[
        ...(session.avgHr === null ? [] : [`average ${session.avgHr}`]),
        ...(session.maxHr === null ? [] : [`max ${session.maxHr}`]),
      ].join(', ')} bpm`,
    )
  const zones = session.zoneS === null ? null : zoneWords(session.zoneS)
  if (zones !== null) lines.push(zones)
  if (session.strain !== null) lines.push(`Strain ${session.strain.toFixed(1)}`)
  if (session.intensitySource === 'whoop')
    lines.push('Heart rate, zones and strain are from WHOOP.')
  else if (session.intensitySource === 'health-hr') {
    if (session.zoneS === null)
      lines.push('No zones: add your birth year or max heart rate in Goals, About you.')
    else {
      // Counted zones can only cover the minutes that have samples.
      const covered = session.zoneS.reduce((sum, seconds) => sum + seconds, 0)
      const elapsed = (Date.parse(session.endedAt) - Date.parse(session.startedAt)) / 1000
      if (covered < elapsed * ZONE_COVERAGE_MIN)
        lines.push(
          `Heart rate covers only ${Math.round(covered / 60)} of ${Math.round(elapsed / 60)} min, so these zone times are too low.`,
        )
      lines.push(
        'Zones are counted from heart rate in Apple Health against your max heart rate: the one you entered, else an estimate from your age or the highest a session has recorded.',
      )
    }
  } else if (session.source === 'health') lines.push('No heart-rate data for this session.')
  if (session.kcal !== null) {
    const settingsNow = settingsOf(session, 1)
    const reason = settingsNow === null ? null : (acsmNetKcal(settingsNow)?.reason ?? null)
    const confidence = !session.kcalLowConfidence
      ? ''
      : `, low confidence${reason === null ? '' : `: ${reason}`}`
    lines.push(`About ${session.kcal} kcal above rest (ACSM estimate${confidence})`)
  }
  if (session.rpe !== null) lines.push(`Effort ${session.rpe} of 10`)
  return lines
}

// ---- Gym cardio log --------------------------------------------------------------------------

export interface GymCardioForm {
  machine: CardioMachine
  minutes: string
  /** Treadmill: km/h for a kg account, mph for a lb account. */
  speed: string
  incline: string
  watts: string
  level: string
  /** Effort for the whole session, 0 to 10; null when not rated. */
  rpe: number | null
}

export const blankGymCardio = (): GymCardioForm => ({
  machine: 'treadmill',
  minutes: '30',
  speed: '',
  incline: '0',
  watts: '',
  level: '',
  rpe: null,
})

const MAX_SPEED_KPH = 40
const numberOf = (text: string): number | null => {
  const trimmed = text.trim().replace(',', '.')
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}
const within = (value: number | null, min: number, max: number) =>
  value !== null && value >= min && value <= max

const kphOf = (form: GymCardioForm, unit: Unit): number | null => {
  const speed = numberOf(form.speed)
  if (speed === null) return null
  return Math.round(speed * (unit === 'kg' ? 1 : KM_PER_MILE) * 100) / 100
}

export function checkGymCardio(
  form: GymCardioForm,
  unit: Unit,
): Partial<Record<'minutes' | 'speed' | 'incline' | 'watts' | 'level', string>> {
  const errors: ReturnType<typeof checkGymCardio> = {}
  if (!within(numberOf(form.minutes), 1, 600)) errors.minutes = 'Enter 1 to 600 minutes'
  if (form.machine === 'treadmill') {
    const kph = kphOf(form, unit)
    if (kph === null || !(kph > 0) || kph > MAX_SPEED_KPH)
      errors.speed =
        unit === 'kg'
          ? `Enter a speed up to ${MAX_SPEED_KPH} km/h`
          : `Enter a speed up to ${Math.round(MAX_SPEED_KPH / KM_PER_MILE)} mph`
    if (!within(numberOf(form.incline), 0, 40)) errors.incline = 'Enter 0 to 40'
  } else {
    if (
      form.machine === 'bike' &&
      form.watts.trim() !== '' &&
      !within(numberOf(form.watts), 0, 2000)
    )
      errors.watts = 'Enter 0 to 2000, or leave it empty'
    if (form.level.trim() !== '' && !within(numberOf(form.level), 0, 100))
      errors.level = 'Enter 0 to 100, or leave it empty'
  }
  return errors
}

/** The equation input for a valid form. */
function settingsOfForm(form: GymCardioForm, unit: Unit, weightKg: number): MachineSettings {
  const minutes = numberOf(form.minutes) ?? 0
  if (form.machine === 'treadmill')
    return {
      machine: 'treadmill',
      speedKph: kphOf(form, unit) ?? 0,
      gradePct: numberOf(form.incline) ?? 0,
      minutes,
      weightKg,
    }
  if (form.machine === 'bike')
    return { machine: 'bike', watts: numberOf(form.watts), minutes, weightKg }
  return { machine: 'stairs', minutes, weightKg }
}

function estimate(
  form: GymCardioForm,
  unit: Unit,
  weightKg: number | null,
): CalorieEstimate | null {
  if (weightKg === null || Object.keys(checkGymCardio(form, unit)).length > 0) return null
  return acsmNetKcal(settingsOfForm(form, unit, weightKg))
}

/** What the form would record for calories, or why there is no number. Empty while invalid. */
export function gymCardioPreview(
  form: GymCardioForm,
  unit: Unit,
  weightKg: number | null,
): string[] {
  if (Object.keys(checkGymCardio(form, unit)).length > 0) return []
  if (form.machine === 'stairs')
    return ['No calorie estimate: there is no validated equation for a stair climber.']
  if (form.machine === 'bike' && numberOf(form.watts) === null)
    return ['No calorie estimate: enter the watts the bike shows.']
  if (weightKg === null) return ['No calorie estimate: it needs a weigh-in from the last 60 days.']
  const result = estimate(form, unit, weightKg)
  if (result === null) return []
  const equation =
    form.machine === 'bike'
      ? 'cycling'
      : treadmillGait(kphOf(form, unit) ?? 0) === 'walk'
        ? 'walking'
        : 'running'
  return [
    `About ${result.kcal} kcal above rest, from the ACSM ${equation} equation.`,
    ...(result.reason === null ? [] : [`Low confidence: ${result.reason}`]),
    "A machine's own calorie number is not used.",
  ]
}

type Saved = { status: 'saved' } | { status: 'failed'; error: unknown }

export function saveGymCardio(
  engine: SyncEngine,
  form: GymCardioForm,
  unit: Unit,
  deps: {
    newId: () => string
    nowMs: () => number
    offsetMinutes: () => number
    /** The owner's current weight, or null when there is no recent weigh-in. */
    weightKg: number | null
  },
): Saved | { status: 'invalid' } {
  if (Object.keys(checkGymCardio(form, unit)).length > 0) return { status: 'invalid' }
  const minutes = numberOf(form.minutes) ?? 0
  const end = deps.nowMs()
  const kph = form.machine === 'treadmill' ? kphOf(form, unit) : null
  const kcal = estimate(form, unit, deps.weightKg)
  const sport: CardioSport =
    form.machine === 'bike'
      ? 'ride'
      : form.machine === 'stairs'
        ? 'stairs'
        : treadmillGait(kph ?? 0)
  try {
    engine.mutate('logCardioSession', {
      id: deps.newId(),
      source: 'gym',
      sport,
      // Logged when it ends: the session is the minutes before now.
      startedAt: isoAtOffset(end - minutes * 60_000, deps.offsetMinutes()),
      endedAt: isoAtOffset(end, deps.offsetMinutes()),
      durationS: Math.round(minutes * 60),
      distanceM: kph === null ? null : Math.round((kph * 1000 * minutes) / 60),
      machine: form.machine,
      speedKph: kph,
      gradePct: form.machine === 'treadmill' ? numberOf(form.incline) : null,
      watts: form.machine === 'bike' ? numberOf(form.watts) : null,
      level: form.machine === 'treadmill' ? null : numberOf(form.level),
      kcal: kcal?.kcal ?? null,
      kcalLowConfidence: kcal?.lowConfidence ?? false,
      rpe: form.rpe,
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

export function saveEffort(engine: SyncEngine, id: string, rpe: number | null): Saved {
  try {
    engine.mutate('updateCardioSession', { id, patch: { rpe } })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

export function deleteCardio(engine: SyncEngine, id: string): Saved {
  try {
    engine.mutate('deleteCardioSession', { id })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
