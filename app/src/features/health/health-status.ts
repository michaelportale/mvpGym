// Settings → Apple Health status (B2): what was sent, what waits and the last error in plain
// words. Reading it never throws.
import type { HealthWriteAccess } from '../../native/health.ts'
import type { HealthLink, HealthState } from './health-store.ts'

export interface HealthStatus {
  on: boolean
  write: HealthWriteAccess
  workouts: number
  weighIns: number
  waiting: number
  skipped: number
  error: string | null
}

export function statusOf(
  state: HealthState,
  links: readonly HealthLink[],
  write: HealthWriteAccess,
): HealthStatus {
  const count = (kind: HealthLink['kind']) =>
    links.filter((l) => l.kind === kind && l.state === 'exported').length
  const linkError = links.find((l) => l.state === 'pending' && l.error !== null)?.error ?? null
  return {
    on: state.enabled,
    write,
    workouts: count('w'),
    weighIns: count('bw'),
    waiting: links.filter((l) => l.state === 'pending').length,
    skipped: links.filter((l) => l.state === 'skipped').length,
    error: linkError ?? state.lastError ?? state.removeError,
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The status card's lines. */
export function statusLines(status: HealthStatus): string[] {
  const lines = [
    status.on ? 'Apple Health is on' : 'Apple Health is off',
    `Write access: ${status.write}`,
    `${plural(status.workouts, 'workout', 'workouts')} in Health`,
    `${plural(status.weighIns, 'weigh-in', 'weigh-ins')} in Health`,
  ]
  if (status.waiting > 0) lines.push(`${status.waiting} waiting`)
  if (status.error !== null) lines.push(`Last error: ${status.error}`)
  if (status.skipped > 0) lines.push(`${status.skipped} skipped: the workout ends before it starts`)
  return lines
}

/** This build has no HealthKit bridge: the owner adds the capability later. */
export const HEALTH_UNAVAILABLE =
  'Not available on this build. Apple Health needs a build with the Health capability.'
