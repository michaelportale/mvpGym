// What to write to Apple Health (B2): pure plans over the replica and the stored links. Each
// object carries Apple's sync identifier and a version; a retry of a plan reuses its version and a
// changed content always gets a higher one, so Health never holds two copies or drops an edit.
import {
  localDate,
  offsetMinutesOf,
  type RowReader,
  weighInRow,
  workoutVolumeKg,
} from '@gym-next/core'
import type { HealthBodyMassSave, HealthWorkoutSave } from '../../native/health.ts'
import { lookupOf, workoutsOf } from '../train/session-model.ts'
import type { HealthLink, LinkKind } from './health-store.ts'

export interface ExportItem<P> {
  key: string
  /** Exactly what Health receives; an unchanged hash writes nothing. */
  hash: string
  /** False for a workout ending at or before its start: skipped, never retried. */
  valid: boolean
  payload: P
}

export type WorkoutPayload = Omit<HealthWorkoutSave, 'syncId' | 'version'>
export type WeightPayload = Omit<HealthBodyMassSave, 'syncId' | 'version'>

export type ExportAction<P> =
  | { kind: 'save'; key: string; syncId: string; version: number; item: ExportItem<P> }
  /** Delete the Health copy, then drop the link or keep it as skipped. */
  | { kind: 'remove'; key: string; syncId: string; next: 'drop'; hash?: undefined }
  | { kind: 'remove'; key: string; syncId: string; next: 'skip'; hash: string }
  | { kind: 'skip'; key: string; syncId: string; hash: string }
  /** A skipped link whose item is gone: nothing in Health to remove. */
  | { kind: 'drop'; key: string }

export function syncIdOf(kind: LinkKind, key: string): string {
  return kind === 'w' ? `mvpgym-w-${key}` : `mvpgym-bw-${key}`
}

/** A version above the stored one even if the clock went backwards. */
export function nextVersion(stored: number | null, nowMs: number): number {
  return stored === null ? nowMs : Math.max(nowMs, stored + 1)
}

const localDay = (iso: string) => localDate(iso, offsetMinutesOf(iso) ?? 0)

/** Finished workouts ending on or after `sinceDay` (D15: history is never back-dated). */
export function workoutExportItems(
  view: RowReader,
  sinceDay: string,
): ExportItem<WorkoutPayload>[] {
  const lookup = lookupOf(view)
  return workoutsOf(view).flatMap((w) => {
    if (w.endedAt === null || localDay(w.endedAt) < sinceDay) return []
    const volume = workoutVolumeKg(w.sets, lookup)
    const payload: WorkoutPayload = {
      start: w.startedAt,
      end: w.endedAt,
      volumeKg: Math.round(volume.kg * 10) / 10,
      partial: volume.partial,
    }
    return [
      {
        key: w.id,
        hash: JSON.stringify(payload),
        valid: Date.parse(w.endedAt) > Date.parse(w.startedAt),
        payload,
      },
    ]
  })
}

/** Manual weigh-ins on or after `sinceDay`. Imported (Health) entries are never written back. */
export function weightExportItems(view: RowReader, sinceDay: string): ExportItem<WeightPayload>[] {
  return view.list('weigh_ins').flatMap((raw) => {
    const row = weighInRow.parse(raw)
    if (row.source !== 'manual' || row.day < sinceDay) return []
    const payload: WeightPayload = { at: row.measuredAt, load: row.load }
    return [{ key: row.day, hash: JSON.stringify(payload), valid: true, payload }]
  })
}

export function exportPlan<P>(
  kind: LinkKind,
  items: readonly ExportItem<P>[],
  links: readonly HealthLink[],
  nowMs: number,
): ExportAction<P>[] {
  const byKey = new Map(links.filter((l) => l.kind === kind).map((l) => [l.key, l]))
  const actions: ExportAction<P>[] = []
  const seen = new Set<string>()
  for (const item of items) {
    seen.add(item.key)
    const link = byKey.get(item.key)
    const syncId = syncIdOf(kind, item.key)
    if (!item.valid) {
      if (link === undefined) actions.push({ kind: 'skip', key: item.key, syncId, hash: item.hash })
      else if (link.state !== 'skipped')
        actions.push({ kind: 'remove', key: item.key, syncId, next: 'skip', hash: item.hash })
      continue
    }
    if (link === undefined) {
      actions.push({ kind: 'save', key: item.key, syncId, version: nowMs, item })
    } else if (link.state === 'skipped' || link.hash !== item.hash) {
      const version = nextVersion(link.state === 'skipped' ? null : link.version, nowMs)
      actions.push({ kind: 'save', key: item.key, syncId, version, item })
    } else if (link.state === 'pending') {
      actions.push({ kind: 'save', key: item.key, syncId, version: link.version, item })
    }
  }
  for (const link of byKey.values()) {
    if (seen.has(link.key)) continue
    actions.push(
      link.state === 'skipped'
        ? { kind: 'drop', key: link.key }
        : { kind: 'remove', key: link.key, syncId: link.syncId, next: 'drop' },
    )
  }
  return actions
}
