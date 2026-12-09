// Settings → Apple Health status (B2): what was sent, what waits and the last error in plain
// words. Reading it never throws.
import type { HealthWriteAccess } from '../../native/health.ts'
import type { HealthLink, HealthState } from './health-store.ts'

export interface HealthStatus {
  on: boolean
  /** Write access per type; read access is never reported by HealthKit. */
  access: HealthWriteAccess
  workouts: number
  weighIns: number
  waiting: number
  skipped: number
  /** Runs, rides and swims are read from Health. */
  cardio: boolean
  error: string | null
}

export function statusOf(
  state: HealthState,
  links: readonly HealthLink[],
  access: HealthWriteAccess,
): HealthStatus {
  const count = (kind: HealthLink['kind']) =>
    links.filter((l) => l.kind === kind && l.state === 'exported').length
  const linkError = links.find((l) => l.state === 'pending' && l.error !== null)?.error ?? null
  return {
    on: state.enabled,
    access,
    workouts: count('w'),
    weighIns: count('bw'),
    waiting: links.filter((l) => l.state === 'pending').length,
    skipped: links.filter((l) => l.state === 'skipped').length,
    cardio: state.enabled && state.cardio,
    error: linkError ?? state.lastError ?? state.removeError,
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The status card's lines. */
export function statusLines(status: HealthStatus): string[] {
  const lines = [
    status.on ? 'Apple Health is on' : 'Apple Health is off',
    ...(status.on
      ? [
          `Workouts: saving ${status.access.workouts}`,
          `Body weight: saving ${status.access.bodyMass}`,
          'Body weight: reading not shown (Apple keeps it private)',
          status.cardio
            ? 'Runs, rides and swims: reading from Health'
            : 'Runs, rides and swims: not reading yet',
          ...(denied(status) ? [HEALTH_ACCESS_HINT] : []),
        ]
      : []),
    `${plural(status.workouts, 'workout', 'workouts')} in Health`,
    `${plural(status.weighIns, 'weigh-in', 'weigh-ins')} in Health`,
  ]
  if (status.waiting > 0) lines.push(`${status.waiting} waiting`)
  if (status.error !== null) lines.push(`Last error: ${status.error}`)
  if (status.skipped > 0) lines.push(`${status.skipped} skipped: the workout ends before it starts`)
  return lines
}

/** Where to allow access again once it was denied (HealthKit never asks twice). */
export const HEALTH_ACCESS_HINT =
  'To allow it, open the Health app, tap your profile picture, then Apps, then mvpGym.'

const denied = (status: HealthStatus) =>
  status.access.workouts === 'off' || status.access.bodyMass === 'off'

/** What to announce after turning Health on: on is only on when no type was denied. */
export function enableOutcome(status: HealthStatus): { ok: boolean; message: string } {
  if (!status.on) return { ok: false, message: 'Apple Health not turned on' }
  if (denied(status))
    return {
      ok: false,
      message: `Apple Health on, but Health access is off. ${HEALTH_ACCESS_HINT}`,
    }
  return { ok: true, message: 'Apple Health on' }
}

/** The turn-off question. Removal deletes this app's objects in Health, which Health syncs away. */
export const TURN_OFF_PROMPT = {
  title: 'Turn off Apple Health?',
  message:
    'mvpGym stops sending and reading at once. Your training in mvpGym is kept either way. ' +
    'Removing deletes the workouts and weigh-ins mvpGym wrote to Health, from every device ' +
    'signed in to your Apple Account.',
  keep: 'Turn off',
  remove: 'Also remove everything mvpGym wrote to Health',
}

/** HealthKit is not available on this device (for example an iPad without the Health app). */
export const HEALTH_UNAVAILABLE = 'Apple Health is not available on this device.'
