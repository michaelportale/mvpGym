// Who gets a weight-loss target, and how low it may go. Pure rules: energy.ts applies them to every
// target it states, and training-mutations.ts to every goal it stores, so the app, the API and an
// agent all meet the same limits.

/** The adult underweight line. Refusing at it is common vendor practice; no guideline sets one for apps. */
export const MIN_LOSS_BMI = 18.5
/**
 * Never stated and never stored: diets under 800 kcal a day belong in medical care (AHA/ACC/TOS
 * 2013, NICE NG246).
 */
export const MIN_KCAL = 800
/** The usual floors for a loss target. [H: guideline prescriptions turned into convention] */
export const LOSS_FLOOR_KCAL = { female: 1200, male: 1500 } as const
/** With less than this left above the floor, the floor would only look like a loss target. [H] */
export const MIN_REAL_DEFICIT_KCAL = 100

export type LossRefusal =
  | 'turned_off'
  | 'under_18'
  | 'low_weight'
  | 'low_goal_weight'
  | 'missing_details'
  | 'no_room'
  | 'low_estimate'

export interface LossInput {
  birthYear: number | null
  heightCm: number | null
  weightKg: number | null
  goalWeightKg: number | null
  /** The owner asked for no weight-loss targets. */
  turnedOff: boolean
  /** The owner's local day. */
  today: string
}

/** Why this person gets no weight-loss target, or null when they may have one. */
export function lossRefusal(
  input: LossInput,
): Exclude<LossRefusal, 'no_room' | 'low_estimate'> | null {
  const { birthYear, heightCm, weightKg, goalWeightKg, turnedOff, today } = input
  if (turnedOff) return 'turned_off'
  // Only the birth year is known, so someone who turns 18 this year may still be 17.
  if (birthYear !== null && Number(today.slice(0, 4)) - birthYear <= 18) return 'under_18'
  const tooLight = (kg: number | null) =>
    kg !== null && heightCm !== null && kg / (heightCm / 100) ** 2 < MIN_LOSS_BMI
  if (tooLight(weightKg)) return 'low_weight'
  if (tooLight(goalWeightKg)) return 'low_goal_weight'
  return birthYear === null || heightCm === null || weightKg === null ? 'missing_details' : null
}

/** The refusal in plain words, for the app, the API's error and the MCP notes. */
export const LOSS_REFUSAL_TEXT: Readonly<Record<LossRefusal, string>> = {
  turned_off: 'Weight-loss targets are turned off in About you.',
  under_18:
    'No weight-loss target is set for anyone under 18, or in the year they turn 18. A doctor or dietitian can help.',
  low_weight:
    'No weight-loss target is set, because this weight is in the underweight range for your height. A doctor or dietitian can help.',
  low_goal_weight:
    'No weight-loss target is set, because your goal weight is in the underweight range for your height.',
  missing_details:
    'A weight-loss target needs your birth year, height and a recent weigh-in first.',
  no_room:
    'No weight-loss target is set, because your estimated spending leaves no room for a safe deficit. Holding weight is an option.',
  low_estimate:
    'No calorie target is set, because the estimate comes out under 800 kcal a day. Some days are probably only partly logged.',
}

export const LOW_GOAL_WEIGHT_TEXT =
  'This goal weight is in the underweight range for your height, so it is not saved. If you want to gain up to it, add a weigh-in first. A doctor or dietitian can help.'

/** A calorie target as it may be shown: one stored before the limits, under 800, reads as unset. */
export const statedKcal = (kcal: number | null): number | null =>
  kcal !== null && kcal < MIN_KCAL ? null : kcal
