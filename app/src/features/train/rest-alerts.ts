// Rest alerts (session spec S5): one local notification per session at the rest deadline. Pure
// planning (desiredAlert, planAlerts) plus a small controller that runs native calls one at a
// time with a per-job timeout, so a hung call can never block logging or change the schedule
// late. Permission is asked at the first rest start only, never on launch or restore.
import type { Rest, RowReader } from '@gym-next/core'
import { remainingMs } from '@gym-next/core'
import type {
  AlertRequest,
  NotificationsPort,
  OsPermission,
  ScheduledAlert,
} from '../../native/notifications.ts'
import type { RestActivityContent } from '../../native/rest-activity.ts'
import { restActivityContent } from './rest-activity.ts'
import { activeWorkoutId, type SessionView, sessionView } from './session-model.ts'
import type { SessionStore } from './session-store.ts'

const PREFIX = 'rest-'

/** One id per session: scheduling again replaces, so there is never a duplicate or stale alert. */
export const restAlertId = (workoutId: string): string => `${PREFIX}${workoutId}`

const restWorkoutOf = (id: string): string | null =>
  id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null

/** True for a rest alert's id (tapping one opens the Workout screen). */
export const isRestAlert = (id: string): boolean => restWorkoutOf(id) !== null

/** The open session, and what comes next in it ("Bench Press, set 2"), null when nothing is left. */
export interface AlertSession {
  workoutId: string
  next: string | null
}

/** The one alert a running rest wants; none when paused, over, or its session is not open. */
export function desiredAlert(
  rest: Rest | null,
  session: AlertSession | null,
  nowMs: number,
): AlertRequest | null {
  if (rest === null || session === null || rest.workoutId !== session.workoutId) return null
  if (rest.deadlineMs === null || remainingMs(rest, nowMs) === 0) return null
  return {
    id: restAlertId(rest.workoutId),
    fireAtMs: rest.deadlineMs,
    title: 'Rest over',
    body: session.next === null ? 'Back to your workout' : `Next: ${session.next}`,
  }
}

/** "Bench Press, set 2" or "Squat, warm-up 1": the session's current set, null when all done. */
export function nextLine(session: SessionView | null): string | null {
  if (session === null || session.currentSetId === null) return null
  for (const group of session.groups) {
    const set = group.sets.find((s) => s.id === session.currentSetId)
    if (set !== undefined)
      return `${group.name}, ${set.kind === 'warmup' ? 'warm-up' : 'set'} ${set.number}`
  }
  return null
}

/**
 * The alert the stored rest of the open session implies, for reconcile, and what the Live
 * Activity shows for the same rest (step 9d).
 */
export function alertSnapshotOf(
  view: RowReader,
  store: SessionStore,
  nowMs: number,
): {
  desired: AlertRequest | null
  openWorkoutId: string | null
  activity: RestActivityContent | null
} {
  const openWorkoutId = activeWorkoutId(view)
  if (openWorkoutId === null) return { desired: null, openWorkoutId, activity: null }
  const session = sessionView(view, openWorkoutId, store.draftsFor(openWorkoutId), null, store)
  const next = nextLine(session)
  const rest = store.rest(openWorkoutId)
  return {
    desired: desiredAlert(rest, { workoutId: openWorkoutId, next }, nowMs),
    openWorkoutId,
    activity: restActivityContent(rest, { workoutId: openWorkoutId, next }, nowMs),
  }
}

export interface AlertPlan {
  schedule: AlertRequest[]
  cancel: string[]
  dismiss: string[]
}

/**
 * What to change so the system matches `desired`: cancel every other rest alert (another session,
 * an old deadline), schedule the desired one unless it is already there, and dismiss delivered
 * rest alerts of any session that is no longer open. Other notifications are never touched.
 */
export function planAlerts(
  desired: AlertRequest | null,
  scheduled: readonly ScheduledAlert[],
  presented: readonly string[],
  openWorkoutId: string | null,
): AlertPlan {
  let already = false
  const cancel: string[] = []
  for (const alert of scheduled) {
    if (restWorkoutOf(alert.id) === null) continue
    if (desired !== null && alert.id === desired.id && alert.fireAtMs === desired.fireAtMs)
      already = true
    else cancel.push(alert.id)
  }
  const dismiss = presented.filter((id) => {
    const workoutId = restWorkoutOf(id)
    return workoutId !== null && workoutId !== openWorkoutId
  })
  return { schedule: desired !== null && !already ? [desired] : [], cancel, dismiss }
}

/** Foreground and active: the in-app rest end and a haptic cover it, so no banner or sound. */
export function foregroundPresentation(appState: string): boolean {
  return appState !== 'active'
}

export type AlertPermission = 'granted' | 'ask' | 'off'

export function permissionState(os: OsPermission): AlertPermission {
  return os === 'granted' ? 'granted' : os === 'denied' ? 'off' : 'ask'
}

/** True the first time alerts are found off in a session: show "Rest alerts are off" once. */
export function alertsOffNotice(
  store: SessionStore,
  workoutId: string,
  permission: AlertPermission,
): boolean {
  if (permission !== 'off') return false
  try {
    if (store.flag(workoutId, 'alerts-off-shown')) return false
    store.setFlag(workoutId, 'alerts-off-shown')
    return true
  } catch {
    return false
  }
}

type SetTimer = (fn: () => void, ms: number) => void

/** A port whose writes do nothing once its job is over (finished or timed out). */
function guarded(port: NotificationsPort, live: () => boolean): NotificationsPort {
  const write =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      if (live()) await fn(...args)
    }
  return {
    permission: () => port.permission(),
    requestPermission: () => port.requestPermission(),
    scheduled: () => port.scheduled(),
    presented: () => port.presented(),
    schedule: write((alert: AlertRequest) => port.schedule(alert)),
    cancel: write((id: string) => port.cancel(id)),
    dismiss: write((id: string) => port.dismiss(id)),
  }
}

export type JobResult = 'done' | 'timeout' | 'failed'

/**
 * Native jobs run one after another. A job that outlives `timeoutMs` is abandoned: the next job
 * starts, and anything the abandoned one tries to write later is ignored.
 */
export function createJobQueue(deps: { timeoutMs: number; setTimer: SetTimer }) {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    run(
      port: NotificationsPort,
      job: (port: NotificationsPort) => Promise<void>,
    ): Promise<JobResult> {
      const result = tail.then(
        () =>
          new Promise<JobResult>((resolve) => {
            let live = true
            const end = (outcome: JobResult) => {
              if (!live) return
              live = false
              resolve(outcome)
            }
            deps.setTimer(() => end('timeout'), deps.timeoutMs)
            job(guarded(port, () => live)).then(
              () => end('done'),
              () => end('failed'),
            )
          }),
      )
      tail = result
      return result
    },
  }
}

export type AlertSnapshot = () => { desired: AlertRequest | null; openWorkoutId: string | null }

export interface RestAlerts {
  /** Launch, foreground and every rest change: make the system match the stored rest. */
  reconcile(snapshot: AlertSnapshot): Promise<void>
  /** A rest just started from the user's log: ask permission the first time, then reconcile. */
  restStarted(snapshot: AlertSnapshot): Promise<AlertPermission>
  /** The current permission (bounded wait), e.g. on return from Settings. Never asks. */
  permission(): Promise<AlertPermission>
}

export function createRestAlerts(deps: {
  port: NotificationsPort
  setTimer: SetTimer
  jobTimeoutMs?: number
  permissionWaitMs?: number
}): RestAlerts {
  const queue = createJobQueue({ timeoutMs: deps.jobTimeoutMs ?? 5_000, setTimer: deps.setTimer })
  let asking: Promise<OsPermission> | null = null

  const reconcile = async (snapshot: AlertSnapshot): Promise<void> => {
    await queue.run(deps.port, async (port) => {
      const granted = (await port.permission()) === 'granted'
      const { desired, openWorkoutId } = snapshot()
      const plan = planAlerts(
        granted ? desired : null,
        await port.scheduled(),
        await port.presented(),
        openWorkoutId,
      )
      for (const id of plan.cancel) await port.cancel(id)
      for (const id of plan.dismiss) await port.dismiss(id)
      for (const alert of plan.schedule) await port.schedule(alert)
    })
  }

  /** `call`'s answer, or 'unknown' after the bounded wait or on an error. */
  const bounded = (call: Promise<OsPermission>): Promise<OsPermission | 'unknown'> => {
    const wait = new Promise<'unknown'>((resolve) =>
      deps.setTimer(() => resolve('unknown'), deps.permissionWaitMs ?? 3_000),
    )
    return Promise.race([call.catch(() => 'unknown' as const), wait])
  }
  const current = (): Promise<OsPermission | 'unknown'> => {
    try {
      return bounded(deps.port.permission())
    } catch {
      return Promise.resolve('unknown')
    }
  }
  const stateOf = (os: OsPermission | 'unknown'): AlertPermission =>
    os === 'unknown' ? 'ask' : permissionState(os)
  /** The prompt's answer, or 'unknown' after the bounded wait. Asked once per app run. */
  const ask = (): Promise<OsPermission | 'unknown'> => {
    asking ??= deps.port.requestPermission().catch(() => 'undetermined' as const)
    return bounded(asking)
  }

  return {
    reconcile,
    async restStarted(snapshot) {
      let os = await current()
      // Only a known "undetermined" asks; a check that timed out never shows the prompt.
      if (os === 'undetermined') os = await ask()
      await reconcile(snapshot)
      return stateOf(os)
    },
    permission: async () => stateOf(await current()),
  }
}
