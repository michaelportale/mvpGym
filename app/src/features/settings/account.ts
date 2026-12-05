import type { TrainingRow } from '@gym-next/core'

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
