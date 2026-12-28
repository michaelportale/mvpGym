// Test support for the Plan model tests: the plan row as a pull delivers it, and an engine whose
// pushes the server refuses. Not shipped code: only *.test.ts files import it.
import {
  type Change,
  createMemoryReplicaStorage,
  createSyncEngine,
  type SyncEngine,
  type SyncTransport,
  setWeekday,
  type Weekday,
} from '@mvpgym/core'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { routinesOf, workoutsOf } from '../train/session-model.ts'
import { newId, relaunch, type Session } from '../train/train-fixtures.ts'
import { type ScheduleCtx, writePlan } from './schedule-model.ts'

/** Seeds the synced plan row as the first pull would, then relaunches. */
export function withPlan(s: Session, fields: Record<string, unknown> = {}): Session {
  const id = newId()
  createSqliteReplica(s.db).applyChange({
    id,
    op: 'put',
    table: 'plan',
    row: { id, mode: 'none', ...fields },
  })
  return relaunch(s)
}

/** Plans a weekday every week by name; the app plans from a date (`assignDay`). */
export function setWeekdayRoutine(
  engine: SyncEngine,
  day: Weekday,
  routineId: string | null,
  ctx: ScheduleCtx,
) {
  const live = new Set(routinesOf(engine.view()).map((r) => r.id))
  const workouts = workoutsOf(engine.view())
  return writePlan(engine, (plan) => setWeekday(plan, day, routineId, live, { ...ctx, workouts }))
}

let draws = 0

/** An engine bound to a server that refuses every push with `code`, and pulls only `changes`. */
export function refusingEngine(code: string, changes: Change[] = []): SyncEngine {
  const transport: SyncTransport = {
    push: async () => ({ kind: 'rejected', status: 409, code }),
    pull: async () => ({ kind: 'ok', historyId: 'h', cursor: 0, hasMore: false, changes }),
  }
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport,
    now: () => Date.parse('2026-12-05T18:00:00Z'),
    random: () => {
      draws += 1
      const bytes = new Uint8Array(10)
      bytes[8] = Math.floor(draws / 256)
      bytes[9] = draws % 256
      return bytes
    },
  })
  engine.bindUser('user')
  return engine
}

/** Saturday 5 December 2026, 20:30 in UTC+1 (after the fixtures' 18:00-19:00 workouts). */
export const NOW = '2026-12-05T20:30:00.000+01:00'
export const TODAY = '2026-12-05'
