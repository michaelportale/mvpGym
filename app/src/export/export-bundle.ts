// F2: every finished workout plus the pending queue as one JSON file, in the API's row and
// mutation shapes so it can be re-imported later. It carries the app version, the export time and
// the account id, and nothing secret: no token or password ever reaches this module. Progress
// photos stay on the phone (D19) and are not included.
import {
  buildView,
  isFinished,
  type PendingMutation,
  type ReplicaStorage,
  type RowReader,
} from '@gym-next/core'

export interface ExportMeta {
  accountId: string | null
  appVersion: string
  nowIso: string
}

export type ExportResult =
  | { kind: 'bundle'; json: string; filename: string }
  | { kind: 'empty'; message: string }

export function buildExportBundle(
  input: { view: RowReader; pending: readonly PendingMutation[] } & ExportMeta,
): ExportResult {
  const workouts = input.view
    .list('workouts')
    .filter((w) => isFinished({ endedAt: typeof w.endedAt === 'string' ? w.endedAt : null }))
  const ids = new Set(workouts.map((w) => w.id))
  const sets = input.view.list('sets').filter((s) => ids.has(String(s.workoutId)))
  if (workouts.length === 0 && input.pending.length === 0)
    return { kind: 'empty', message: 'Nothing to export yet.' }
  const bundle = {
    format: 'mvpgym-export',
    version: 1,
    appVersion: input.appVersion,
    exportedAt: input.nowIso,
    accountId: input.accountId,
    workouts,
    sets,
    pending: input.pending.map((m) => ({ id: m.id, name: m.name, args: m.args, state: m.state })),
  }
  return {
    kind: 'bundle',
    json: JSON.stringify(bundle, null, 2),
    filename: `mvpgym-export-${input.nowIso.slice(0, 10)}.json`,
  }
}

/** For the error boundary: reads storage itself, needing nothing a crashed screen held. */
export function exportFromStorage(storage: ReplicaStorage, meta: ExportMeta): ExportResult {
  const { view } = buildView(storage, meta.nowIso)
  return buildExportBundle({
    view,
    pending: storage.pending(),
    ...meta,
    accountId: meta.accountId ?? storage.userId(),
  })
}
