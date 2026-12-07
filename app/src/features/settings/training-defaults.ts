// Settings > Training defaults (D4): rest, burst rest, bar and plate sizes, written through the
// existing `updateSettings` mutation. Blank means "use the register default" (null in the row).
import {
  cleanNumber,
  convert,
  defaultPlates,
  type Load,
  roundToIncrement,
  ruleValue,
  type SyncEngine,
  type TrainingRow,
  type Unit,
} from '@gym-next/core'
import { displayLoad } from '../train/format.ts'

/** The four fields as typed. */
export interface DefaultsDraft {
  rest: string
  burstRest: string
  bar: string
  plates: string
}

export type DefaultsField = keyof DefaultsDraft
export type DefaultsErrors = Partial<Record<DefaultsField, string>>

export interface DefaultsPatch {
  restSeconds: number | null
  burstRestSeconds: number | null
  bar: Load | null
  plates: { unit: Unit; sizes: number[] } | null
}

// The settings schema's bounds (core/src/training-schemas.ts settingsRow).
const MAX_REST = 3600
const MAX_BURST_REST = 600
const MAX_PLATE = 100
/** Below the schema's > 0: a smaller "plate" is a typo, and the plate maths can't use it. */
const MIN_PLATE = 0.25
const MAX_PLATES = 20

const PLATE_STEP = 0.01

const sizesText = (sizes: readonly number[]) => sizes.join(', ')

/** The register defaults, shown as placeholders so a blank field says what it means. */
export function defaultsPlaceholders(unit: Unit): DefaultsDraft {
  return {
    rest: String(ruleValue('rest-defaults', 'restSeconds')),
    burstRest: String(ruleValue('rest-defaults', 'burstRestSeconds')),
    bar: String(ruleValue('load-increments', `${unit}Bar`)),
    plates: sizesText(defaultPlates(unit)),
  }
}

function positiveInt(value: unknown): string {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? String(value) : ''
}

/** The saved defaults as editable text in the settings unit; "" where none is set. */
export function defaultsDraftOf(rows: readonly TrainingRow[], unit: Unit): DefaultsDraft {
  const row = rows[0]
  const bar = row?.bar as Load | null | undefined
  const plates = row?.plates as { unit: Unit; sizes: number[] } | null | undefined
  const shownBar = displayLoad(bar ?? null, unit)
  return {
    rest: positiveInt(row?.restSeconds),
    burstRest: positiveInt(row?.burstRestSeconds),
    bar: shownBar === null ? '' : String(shownBar.value),
    plates:
      plates == null || !Array.isArray(plates.sizes)
        ? ''
        : sizesText(
            plates.sizes.map((size) =>
              plates.unit === unit
                ? size
                : cleanNumber(roundToIncrement(convert(size, plates.unit, unit), PLATE_STEP)),
            ),
          ),
  }
}

const NUMBER = /^\d+(\.\d+)?$/

function parseNumber(text: string): number | null {
  const trimmed = text.trim()
  return NUMBER.test(trimmed) ? Number(trimmed) : null
}

function parseSeconds(text: string, max: number): number | null | undefined {
  if (text.trim() === '') return null
  const value = parseNumber(text)
  return value !== null && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined
}

function parsePlates(text: string): number[] | null | undefined {
  const parts = text.split(/[,\s]+/).filter((part) => part !== '')
  if (parts.length === 0) return null
  const sizes: number[] = []
  for (const part of parts) {
    const value = parseNumber(part)
    if (value === null || value < MIN_PLATE || value > MAX_PLATE) return undefined
    if (!sizes.includes(value)) sizes.push(value)
  }
  return sizes.length <= MAX_PLATES ? sizes.sort((a, b) => b - a) : undefined
}

/** Validates the draft as the settings schema would; each bad field gets its own message. */
export function parseDefaults(
  draft: DefaultsDraft,
  unit: Unit,
): { ok: true; patch: DefaultsPatch } | { ok: false; errors: DefaultsErrors } {
  const placeholder = defaultsPlaceholders(unit)
  const errors: DefaultsErrors = {}
  const restSeconds = parseSeconds(draft.rest, MAX_REST)
  if (restSeconds === undefined)
    errors.rest = `Enter whole seconds from 1 to ${MAX_REST}, or leave blank for ${placeholder.rest}.`
  const burstRestSeconds = parseSeconds(draft.burstRest, MAX_BURST_REST)
  if (burstRestSeconds === undefined)
    errors.burstRest = `Enter whole seconds from 1 to ${MAX_BURST_REST}, or leave blank for ${placeholder.burstRest}.`
  const barValue = draft.bar.trim() === '' ? null : parseNumber(draft.bar)
  if (draft.bar.trim() !== '' && barValue === null)
    errors.bar = `Enter a bar weight in ${unit}, or leave blank for ${placeholder.bar} ${unit}.`
  // "2,5" could be 2.5 or the plates 2 and 5: refused rather than guessed.
  const ambiguous = /\d,\d/.test(draft.plates)
  const sizes = ambiguous ? undefined : parsePlates(draft.plates)
  if (ambiguous)
    errors.plates =
      'Separate plates with a comma and a space (20, 10) and use a dot for decimals (2.5).'
  else if (sizes === undefined)
    errors.plates = `Enter 1 to ${MAX_PLATES} plate sizes from ${MIN_PLATE} to ${MAX_PLATE}, separated by commas, or leave blank for the full set.`
  if (
    restSeconds === undefined ||
    burstRestSeconds === undefined ||
    sizes === undefined ||
    errors.bar !== undefined
  )
    return { ok: false, errors }
  return {
    ok: true,
    patch: {
      restSeconds,
      burstRestSeconds,
      bar: barValue === null ? null : { value: barValue, unit },
      plates: sizes === null ? null : { unit, sizes },
    },
  }
}

/** The errors once `field` is edited: its own goes, the rest stay until the next Save. */
export function clearError(errors: DefaultsErrors, field: DefaultsField): DefaultsErrors {
  if (errors[field] === undefined) return errors
  const { [field]: _, ...rest } = errors
  return rest
}

export type DefaultsWrite =
  | { status: 'saved' }
  | { status: 'unchanged' }
  | { status: 'refused'; errors: DefaultsErrors }
  | { status: 'failed'; error: unknown }

const PATCH_KEY: Record<DefaultsField, keyof DefaultsPatch> = {
  rest: 'restSeconds',
  burstRest: 'burstRestSeconds',
  bar: 'bar',
  plates: 'plates',
}

/**
 * Checks and writes only the fields whose text differs from `saved` (the draft as last read), so
 * a bar shown converted into the settings unit is not rewritten when it was left alone.
 */
export function saveTrainingDefaults(
  engine: SyncEngine,
  settingsId: string,
  draft: DefaultsDraft,
  saved: DefaultsDraft,
  unit: Unit,
): DefaultsWrite {
  const fields = Object.keys(PATCH_KEY) as DefaultsField[]
  const changed = fields.filter((field) => draft[field].trim() !== saved[field].trim())
  // Only edited fields are checked: a stored value the form would refuse (an agent's write, a
  // unit conversion) must not block saving something else. Unedited ones parse as blank.
  const pick = (field: DefaultsField) => (changed.includes(field) ? draft[field] : '')
  const checked: DefaultsDraft = {
    rest: pick('rest'),
    burstRest: pick('burstRest'),
    bar: pick('bar'),
    plates: pick('plates'),
  }
  const parsed = parseDefaults(checked, unit)
  if (!parsed.ok) return { status: 'refused', errors: parsed.errors }
  const patch: Partial<DefaultsPatch> = {}
  for (const field of changed) {
    const key = PATCH_KEY[field]
    Object.assign(patch, { [key]: parsed.patch[key] })
  }
  if (Object.keys(patch).length === 0) return { status: 'unchanged' }
  try {
    engine.mutate('updateSettings', { id: settingsId, patch })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
