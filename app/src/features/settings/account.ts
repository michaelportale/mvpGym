import {
  convert,
  InvalidMutationError,
  MAX_WEIGH_IN_LB,
  parseWeighInInput,
  roundToIncrement,
  type SyncEngine,
  type TrainingRow,
  type Unit,
  WEIGH_IN_INCREMENT,
} from '@mvpgym/core'
import { displayLoad } from '../train/format.ts'

export interface Account {
  /** The settings row id, which is the user id. */
  id: string
  displayName: string
  unit: 'kg' | 'lb'
}

/** The account fields from the synced settings rows; null until the first pull brings the row. */
export function accountFrom(rows: readonly TrainingRow[]): Account | null {
  const row = rows[0]
  if (row === undefined) return null
  return {
    id: row.id,
    displayName: typeof row.displayName === 'string' ? row.displayName : '',
    unit: row.unit === 'lb' ? 'lb' : 'kg',
  }
}

/** Checked before `updateSettings`, so the mutation never throws on a blank name. */
export function displayNameError(input: string): string | null {
  return input.trim() === '' ? 'Enter a display name.' : null
}

/** The goal weight (D17) as editable text in the settings unit; "" when none is set. */
export function goalWeightOf(rows: readonly TrainingRow[], unit: Unit): string {
  const goal = rows[0]?.goalWeight as { value: number; unit: Unit } | null | undefined
  const shown = displayLoad(goal ?? null, unit)
  return shown === null ? '' : String(shown.value)
}

export type GoalWrite =
  | { status: 'saved' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

/** Saves typed text as the goal weight in the settings unit; blank clears the goal. */
export function saveGoalWeight(
  engine: SyncEngine,
  settingsId: string,
  typed: string,
  unit: Unit,
): GoalWrite {
  const goalWeight = typed.trim() === '' ? null : parseWeighInInput(typed, unit)
  if (typed.trim() !== '' && goalWeight === null) {
    const max = roundToIncrement(convert(MAX_WEIGH_IN_LB, 'lb', unit), WEIGH_IN_INCREMENT)
    return {
      status: 'refused',
      reason: `Enter a goal weight up to ${max} ${unit}, or leave it blank for none.`,
    }
  }
  try {
    engine.mutate('updateSettings', { id: settingsId, patch: { goalWeight } })
    return { status: 'saved' }
  } catch (error) {
    if (error instanceof InvalidMutationError) return { status: 'refused', reason: error.message }
    return { status: 'failed', error }
  }
}
