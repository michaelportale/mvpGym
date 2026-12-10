// Cardio sessions (step 5): runs, walks, rides, swims and gym-machine cardio. Pure rules for the
// row's identity, heart-rate zones, joining a session to a wearable's workout, and calories from
// machine settings. Calories never come from a machine's display or a wearable. [E 06#1-6]

import { uuidv7 } from './ids.ts'
import { dayIndex, localDayOf } from './local-day.ts'

export const CARDIO_SPORTS = ['run', 'walk', 'ride', 'swim', 'stairs', 'other'] as const
export type CardioSport = (typeof CARDIO_SPORTS)[number]

/** `health`: imported from Apple Health. `gym`: machine cardio logged here. `manual`: typed in. */
export const CARDIO_SOURCES = ['health', 'gym', 'manual'] as const
export type CardioSource = (typeof CARDIO_SOURCES)[number]

export const CARDIO_MACHINES = ['treadmill', 'bike', 'stairs'] as const
export type CardioMachine = (typeof CARDIO_MACHINES)[number]

/** Where a session's heart-rate numbers came from. */
export const INTENSITY_SOURCES = ['whoop', 'health-hr'] as const
export type IntensitySource = (typeof INTENSITY_SOURCES)[number]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The row id of a session imported from Apple Health: a UUIDv7 made from the workout's start and
 * its Health UUID, so every device derives the same id for the same workout. That is the dedupe
 * (source plus external id): a second import is the same row, never a second one.
 */
export function healthCardioId(healthUuid: string, startedAtMs: number): string {
  const hex = healthUuid.toLowerCase()
  if (!UUID.test(hex)) throw new RangeError(`not a Health UUID: ${healthUuid}`)
  const bytes =
    hex
      .replaceAll('-', '')
      .match(/../g)
      ?.map((pair) => Number.parseInt(pair, 16)) ?? []
  // Fold all 16 bytes into the 10 a UUIDv7 leaves free.
  const folded = new Uint8Array(10)
  bytes.forEach((byte, i) => {
    folded[i % 10] = (folded[i % 10] ?? 0) ^ byte
  })
  return uuidv7(startedAtMs, folded)
}

export interface HrMax {
  bpm: number
  /**
   * `measured`: a maximum the owner entered. `observed`: the highest heart rate two sessions
   * reached (`observedMaxHr`). `age`: 208 - 0.7 x age. [E Tanaka]
   */
  basis: 'measured' | 'observed' | 'age'
}

/** How far back a session's max heart rate still says something about today's. [H] */
export const OBSERVED_MAX_DAYS = 365

/**
 * The highest heart rate that two sessions of the last year reached, or null. One reading alone
 * is not trusted: a wrist sensor can spike far above the true maximum, and that one number would
 * move every zone for a year. [H: asking for two sessions is this app's guard, not a tested rule]
 * A session counts on its local day (`localDayOf`).
 */
export function observedMaxHr(
  sessions: readonly { startedAt: string; maxHr: number | null }[],
  today: string,
  offsetMinutes: number,
): number | null {
  const todayIndex = dayIndex(today)
  if (todayIndex === null) throw new RangeError(`invalid day: ${today}`)
  let best: number | null = null
  let second: number | null = null
  for (const { startedAt, maxHr } of sessions) {
    if (maxHr === null) continue
    const index = dayIndex(localDayOf(startedAt, offsetMinutes))
    if (index === null || index > todayIndex || index <= todayIndex - OBSERVED_MAX_DAYS) continue
    if (best === null || maxHr > best) {
      second = best
      best = maxHr
    } else if (second === null || maxHr > second) second = maxHr
  }
  return second
}

/**
 * The max heart rate zones are counted against, or null when nothing is known. An entered
 * maximum wins. A session's highest heart rate is only a lower bound on the true maximum (easy
 * sessions never reach it), so it is used only when it is above the age estimate, and never on
 * its own. [H: the combination is this app's; the evidence names both sources, not the order]
 */
export function hrMaxOf(
  profile: { maxHr: number | null; birthYear: number | null },
  today: string,
  observedBpm: number | null = null,
): HrMax | null {
  if (profile.maxHr !== null) return { bpm: profile.maxHr, basis: 'measured' }
  if (profile.birthYear === null) return null
  const age = Number(today.slice(0, 4)) - profile.birthYear
  const estimate = Math.round(208 - 0.7 * age)
  return observedBpm !== null && observedBpm > estimate
    ? { bpm: observedBpm, basis: 'observed' }
    : { bpm: estimate, basis: 'age' }
}

/**
 * Zone floors for zones counted from heart-rate samples, as a share of max heart rate: zone 0
 * is below 50%, zone 5 from 90%. An assumption [H]: the cutoffs are not verified, and whether
 * the wearable's own zones use the same method (it may use heart-rate reserve) is unconfirmed,
 * so counted zones and wearable zones are not known to be comparable.
 */
export const ZONE_FLOORS = [0.5, 0.6, 0.7, 0.8, 0.9] as const
/** A heart-rate sample counts until the next one, for at most this long. [H] */
export const SAMPLE_HOLD_MS = 60_000

export interface HrSample {
  /** Epoch milliseconds. */
  at: number
  bpm: number
}
export interface TimeWindow {
  start: number
  end: number
}

/** Each in-window sample with the milliseconds it stands for. */
function held(samples: readonly HrSample[], window: TimeWindow): { bpm: number; ms: number }[] {
  const sorted = samples
    .filter(({ at, bpm }) => at >= window.start && at < window.end && bpm > 0)
    .sort((a, b) => a.at - b.at)
  return sorted.map((sample, i) => {
    const next = sorted[i + 1]?.at ?? window.end
    return {
      bpm: sample.bpm,
      ms: Math.min(next, window.end, sample.at + SAMPLE_HOLD_MS) - sample.at,
    }
  })
}

/** Seconds in zones 0 to 5 during the window, or null without a sample inside it. */
export function zoneSeconds(
  samples: readonly HrSample[],
  hrMax: number,
  window: TimeWindow,
): number[] | null {
  if (!(hrMax > 0)) throw new RangeError(`hrMax must be positive, got ${hrMax}`)
  const spans = held(samples, window)
  if (spans.length === 0) return null
  const ms = [0, 0, 0, 0, 0, 0]
  for (const { bpm, ms: span } of spans) {
    const share = bpm / hrMax
    const zone = ZONE_FLOORS.filter((floor) => share >= floor).length
    ms[zone] = (ms[zone] ?? 0) + span
  }
  return ms.map((value) => Math.round(value / 1000))
}

/** The time-weighted average and the maximum heart rate in the window, or null without samples. */
export function hrSummary(
  samples: readonly HrSample[],
  window: TimeWindow,
): { avgHr: number; maxHr: number } | null {
  const spans = held(samples, window).filter(({ ms }) => ms > 0)
  if (spans.length === 0) return null
  const total = spans.reduce((sum, { ms }) => sum + ms, 0)
  const weighted = spans.reduce((sum, { bpm, ms }) => sum + bpm * ms, 0)
  return {
    avgHr: Math.round(weighted / total),
    maxHr: Math.round(Math.max(...spans.map(({ bpm }) => bpm))),
  }
}

/**
 * Two records are the same activity when they overlap for at least this share of the longer of
 * the two. Measured against the longer one, so a three-hour record that merely contains a
 * 40-minute run is not that run. [H]
 */
export const MIN_OVERLAP_SHARE = 0.5

/** Milliseconds two windows share, or 0 when they are not the same activity. */
function sharedMs(a: TimeWindow, b: TimeWindow): number {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start)
  const longer = Math.max(a.end - a.start, b.end - b.start)
  return overlap > 0 && overlap >= longer * MIN_OVERLAP_SHARE ? overlap : 0
}

/** True when two records cover the same activity (the same run written by two devices). */
export function sameActivity(a: TimeWindow, b: TimeWindow): boolean {
  return sharedMs(a, b) > 0
}

/** The index of the candidate that overlaps the session most, or null when none is the same activity. */
export function bestOverlap(session: TimeWindow, candidates: readonly TimeWindow[]): number | null {
  let best: number | null = null
  let bestMs = 0
  candidates.forEach((candidate, index) => {
    const shared = sharedMs(session, candidate)
    if (shared > bestMs) {
      best = index
      bestMs = shared
    }
  })
  return best
}

/** Energy per litre of oxygen. [H: the usual convention] */
const KCAL_PER_LITRE_O2 = 5
/** Above this the walking equation's incline term is not validated. [E 06; low at 12%] */
export const MAX_VALIDATED_GRADE_PCT = 10
/** m/min: ACSM's walking equation covers up to 100, its running equation from 134. */
const WALK_MAX = 100
const RUN_MIN = 134
/** Between them the gait is unknown; the running equation is used from here. [H] */
const GAIT_SWITCH = 120
/** kg.m/min per watt. */
const WORK_PER_WATT = 6.12

/** Which treadmill equation a speed falls under. */
export function treadmillGait(speedKph: number): 'walk' | 'run' {
  return (speedKph * 1000) / 60 < GAIT_SWITCH ? 'walk' : 'run'
}

export type MachineSettings =
  | { machine: 'treadmill'; speedKph: number; gradePct: number; minutes: number; weightKg: number }
  | { machine: 'bike'; watts: number | null; minutes: number; weightKg: number }
  | { machine: 'stairs'; minutes: number; weightKg: number }

export interface CalorieEstimate {
  /** Net of rest, rounded to a whole kcal. */
  kcal: number
  lowConfidence: boolean
  /** Why the confidence is low, in plain words. */
  reason: string | null
}

/**
 * Net calories from the settings entered on a machine, by the ACSM metabolic equations. Null
 * where no equation applies: a bike without watts, and a stair climber (ACSM's stepping equation
 * is for stepping up and down a bench, not a moving staircase).
 */
export function acsmNetKcal(input: MachineSettings): CalorieEstimate | null {
  const { minutes, weightKg } = input
  if (!(minutes > 0) || !(weightKg > 0)) throw new RangeError('minutes and weight must be positive')
  let netVo2: number
  let reason: string | null = null
  if (input.machine === 'stairs') return null
  if (input.machine === 'bike') {
    if (input.watts === null) return null
    if (!(input.watts >= 0)) throw new RangeError('watts must not be negative')
    // Gross is 1.8 x work / mass + 7; the 7 is 3.5 at rest plus 3.5 of unloaded pedalling.
    netVo2 = (1.8 * input.watts * WORK_PER_WATT) / weightKg + 3.5
    if (input.watts < 50 || input.watts > 200)
      reason = 'The equation is validated for 50 to 200 watts.'
  } else {
    const { speedKph, gradePct } = input
    if (!(speedKph > 0) || !(gradePct >= 0))
      throw new RangeError('speed and grade must be positive')
    const speed = (speedKph * 1000) / 60
    const grade = gradePct / 100
    netVo2 =
      treadmillGait(speedKph) === 'walk'
        ? 0.1 * speed + 1.8 * speed * grade
        : 0.2 * speed + 0.9 * speed * grade
    if (speed > WALK_MAX && speed < RUN_MIN)
      reason = 'This speed is between walking and running; the equations cover neither well.'
    if (gradePct > MAX_VALIDATED_GRADE_PCT) reason = 'The incline term is not validated above 10%.'
  }
  return {
    kcal: Math.round((netVo2 * weightKg * minutes * KCAL_PER_LITRE_O2) / 1000),
    lowConfidence: reason !== null,
    reason,
  }
}
