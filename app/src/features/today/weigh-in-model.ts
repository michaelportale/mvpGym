// Today's weigh-in card: one quick entry for today through the body mutation (setWeighIn), which
// keeps one entry per day. The full Body screens come later; this is only the Today card.
import {
  convert,
  MAX_WEIGH_IN_LB,
  parseWeighInInput,
  type RowReader,
  roundToIncrement,
  type SyncEngine,
  type Unit,
  WEIGH_IN_INCREMENT,
  weighInRow,
} from '@gym-next/core'
import { loadText } from '../train/format.ts'

/** Today's weight in the settings unit ("81.4 kg"), or null when none is logged today. */
export function todayWeighIn(view: RowReader, today: string, unit: Unit): string | null {
  const row = view.list('weigh_ins').find((r) => r.day === today)
  if (row === undefined) return null
  return loadText(weighInRow.parse(row).load, unit)
}

export type WeighInWrite =
  | { status: 'saved' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

/** Saves (or replaces) today's manual weigh-in from typed text in the settings unit. */
export function saveTodayWeighIn(
  engine: SyncEngine,
  typed: string,
  unit: Unit,
  ctx: { nowIso: string; today: string },
  deps: { newId: () => string },
): WeighInWrite {
  const load = parseWeighInInput(typed, unit)
  if (load === null) {
    const max = roundToIncrement(convert(MAX_WEIGH_IN_LB, 'lb', unit), WEIGH_IN_INCREMENT)
    return { status: 'refused', reason: `Enter your weight, up to ${max} ${unit}.` }
  }
  try {
    engine.mutate('setWeighIn', {
      id: deps.newId(),
      day: ctx.today,
      load,
      measuredAt: ctx.nowIso,
      source: 'manual',
      healthSampleId: null,
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
