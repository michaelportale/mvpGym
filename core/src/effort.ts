import { REGISTER, type Register, ruleValue } from './science.ts'

export type RirChip = 0 | 1 | 2 | 3 | 4 | '5+'

export const RIR_CHIPS: readonly RirChip[] = [0, 1, 2, 3, 4, '5+']

/** The "looks far from failure" note: a working set with RIR at or above the register cut-off. */
export function farFromFailure(
  set: { kind: string; rir: number | null },
  register: Register = REGISTER,
): boolean {
  return (
    set.kind === 'working' &&
    set.rir !== null &&
    set.rir >= ruleValue('effort-proximity', 'farFromFailureRir', register)
  )
}

/** The chip a stored RIR shows as selected; anything at or above the top chip reads as 5+. */
export function rirChoice(stored: number | null, register: Register = REGISTER): RirChip | null {
  if (stored === null) return null
  if (stored >= ruleValue('effort-proximity', 'maxChip', register)) return '5+'
  return RIR_CHIPS.find((chip) => chip === stored) ?? null
}

/** The RIR to store after tapping a chip; null clears it (tapping the selected chip). */
export function tapRirChip(
  stored: number | null,
  chip: RirChip,
  register: Register = REGISTER,
): number | null {
  if (rirChoice(stored, register) === chip) return null
  return chip === '5+' ? ruleValue('effort-proximity', 'maxChip', register) : chip
}
