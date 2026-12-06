// Weigh-ins (A6): today's entry through the body mutations (setWeighIn / removeWeighIn), which keep
// one entry per day. Used by the Today card, Progress and the Weigh-ins screen.
import {
  convert,
  MAX_WEIGH_IN_LB,
  type PendingMutation,
  parseWeighInInput,
  type RowReader,
  roundToIncrement,
  type SyncEngine,
  type Unit,
  WEIGH_IN_INCREMENT,
  weighInRow,
} from '@gym-next/core'
import { sessionDate } from '../exercises/exercise-detail-model.ts'
import { loadText } from '../train/format.ts'

function entryOn(view: RowReader, day: string) {
  const row = view.list('weigh_ins').find((r) => r.day === day)
  return row === undefined ? null : weighInRow.parse(row)
}

/** Today's weight in the settings unit ("81.4 kg"), or null when none is logged today. */
export function todayWeighIn(view: RowReader, today: string, unit: Unit): string | null {
  const row = entryOn(view, today)
  return row === null ? null : loadText(row.load, unit)
}

export interface TodayLine {
  /** "Today: 81.4 kg". */
  text: string
  /** "(from Apple Health)" for an imported entry, else null. */
  health: string | null
  /** "Will sync later" while a write for today is not yet acknowledged by the server. */
  waiting: string | null
}

/** The Today line, or null when nothing is logged today. */
export function todayLine(
  view: RowReader,
  pending: readonly PendingMutation[],
  today: string,
  unit: Unit,
): TodayLine | null {
  const row = entryOn(view, today)
  if (row === null) return null
  const unsent = pending.some(
    (m) =>
      m.state !== 'acked' &&
      (m.name === 'setWeighIn' || m.name === 'removeWeighIn') &&
      (m.args as { day?: unknown } | null)?.day === today,
  )
  return {
    text: `Today: ${loadText(row.load, unit)}`,
    health: row.source === 'health' ? '(from Apple Health)' : null,
    waiting: unsent ? 'Will sync later' : null,
  }
}

/** Remove is offered only for a manual entry (typed in the app, by an agent, or imported). */
export function canRemoveToday(view: RowReader, today: string): boolean {
  return entryOn(view, today)?.source === 'manual'
}

export interface WeighInLine {
  day: string
  date: string
  value: string
  health: boolean
}

/** Every weigh-in, newest first, in the settings unit. */
export function weighInHistory(view: RowReader, unit: Unit): WeighInLine[] {
  return view
    .list('weigh_ins')
    .map((r) => weighInRow.parse(r))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    .map((r) => ({
      day: r.day,
      date: sessionDate(r.day),
      value: loadText(r.load, unit),
      health: r.source === 'health',
    }))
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

/** Removes today's manual entry; that day's Health reading may come back on the next Health pass. */
export function removeTodayWeighIn(engine: SyncEngine, today: string): WeighInWrite {
  if (!canRemoveToday(engine.view(), today))
    return { status: 'refused', reason: 'Only a weight typed in the app can be removed.' }
  try {
    engine.mutate('removeWeighIn', { day: today })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
