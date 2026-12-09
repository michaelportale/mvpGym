import type { Rest } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { createFakeNotifications, type ScheduledAlert } from '../../native/notifications.ts'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import {
  alertSnapshotOf,
  alertsOffNotice,
  createJobQueue,
  createRestAlerts,
  desiredAlert,
  foregroundPresentation,
  permissionState,
  planAlerts,
  restAlertId,
} from './rest-alerts.ts'
import { completeSet, finishWorkout } from './session-model.ts'
import { createSessionStore } from './session-store.ts'
import { at, BENCH, onDb, routine, setIds, start, withSettings } from './train-fixtures.ts'

const T = 1_000_000
const running = (workoutId = 'w1', deadlineMs = T + 90_000): Rest => ({
  workoutId,
  setId: 's1',
  deadlineMs,
  pausedRemainingMs: null,
})
const open = { workoutId: 'w1', next: 'Bench Press, set 2' }

/** Manual timers: `fire()` runs every timer that is due by then. */
function timers() {
  const queue: { at: number; fn: () => void }[] = []
  let now = 0
  return {
    setTimer: (fn: () => void, ms: number) => void queue.push({ at: now + ms, fn }),
    advance(ms: number) {
      now += ms
      for (const t of queue.filter((t) => t.at <= now)) {
        queue.splice(queue.indexOf(t), 1)
        t.fn()
      }
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('rest alert planning (S5)', () => {
  it('a running rest wants one alert at its deadline, keyed by the session', () => {
    expect(desiredAlert(running(), open, T)).toEqual({
      id: restAlertId('w1'),
      fireAtMs: T + 90_000,
      title: 'Rest over',
      body: 'Next: Bench Press, set 2',
    })
    expect(desiredAlert(running(), { workoutId: 'w1', next: null }, T)?.body).toBe(
      'Back to your workout',
    )
  })

  it('paused, done, finished or missing rest wants none', () => {
    const paused: Rest = { ...running(), deadlineMs: null, pausedRemainingMs: 30_000 }
    expect(desiredAlert(paused, open, T)).toBeNull()
    expect(desiredAlert(running(), open, T + 90_000)).toBeNull()
    expect(desiredAlert(running(), null, T)).toBeNull()
    expect(desiredAlert(running('w2'), open, T)).toBeNull()
    expect(desiredAlert(null, open, T)).toBeNull()
  })

  it('a new deadline replaces the scheduled alert', () => {
    const desired = desiredAlert(running('w1', T + 105_000), open, T)
    const scheduled: ScheduledAlert[] = [{ id: restAlertId('w1'), fireAtMs: T + 90_000 }]
    expect(planAlerts(desired, scheduled, [], 'w1')).toEqual({
      schedule: [desired],
      cancel: [restAlertId('w1')],
      dismiss: [],
    })
    // The same deadline already scheduled: nothing to do.
    expect(
      planAlerts(desired, [{ id: restAlertId('w1'), fireAtMs: T + 105_000 }], [], 'w1'),
    ).toEqual({ schedule: [], cancel: [], dismiss: [] })
  })

  it("another session's rest alert is cancelled; non-rest notifications are untouched", () => {
    const desired = desiredAlert(running(), open, T)
    const scheduled = [
      { id: restAlertId('w0'), fireAtMs: T },
      { id: 'reminder-weigh-in', fireAtMs: T },
    ]
    expect(planAlerts(desired, scheduled, ['reminder-weigh-in'], 'w1')).toEqual({
      schedule: [desired],
      cancel: [restAlertId('w0')],
      dismiss: [],
    })
  })

  it('finished or discarded sessions have their delivered alert dismissed', () => {
    const presented = [restAlertId('w0'), restAlertId('w1'), 'reminder-weigh-in']
    expect(planAlerts(null, [], presented, 'w1').dismiss).toEqual([restAlertId('w0')])
    expect(planAlerts(null, [], presented, null).dismiss).toEqual([
      restAlertId('w0'),
      restAlertId('w1'),
    ])
  })

  it('foreground active suppresses presentation, inactive presents', () => {
    expect(foregroundPresentation('active')).toBe(false)
    expect(foregroundPresentation('inactive')).toBe(true)
    expect(foregroundPresentation('background')).toBe(true)
  })

  it('maps the system permission to granted, ask or off', () => {
    expect(permissionState('granted')).toBe('granted')
    expect(permissionState('undetermined')).toBe('ask')
    expect(permissionState('denied')).toBe('off')
  })
})

describe('rest alert controller (S5)', () => {
  const snapshot = () => ({ desired: desiredAlert(running(), open, T), openWorkoutId: 'w1' })

  it('reconcile schedules what the stored rest implies and is idempotent', async () => {
    const port = createFakeNotifications('granted')
    const alerts = createRestAlerts({ port, setTimer: timers().setTimer })
    await alerts.reconcile(snapshot)
    await alerts.reconcile(snapshot)
    expect([...port.pending.keys()]).toEqual([restAlertId('w1')])
    await alerts.reconcile(() => ({ desired: null, openWorkoutId: null }))
    expect(port.pending.size).toBe(0)
  })

  it('permission is asked only on a rest start, once, and never on restore', async () => {
    const port = createFakeNotifications('undetermined')
    let answer: (value: 'granted') => void = () => {}
    port.answer = () => new Promise((resolve) => (answer = resolve))
    const alerts = createRestAlerts({ port, setTimer: timers().setTimer })
    await alerts.reconcile(snapshot)
    expect(port.prompts).toBe(0)
    expect(port.pending.size).toBe(0)
    const first = alerts.restStarted(snapshot)
    const second = alerts.restStarted(snapshot)
    await flush()
    answer('granted')
    expect(await first).toBe('granted')
    expect(await second).toBe('granted')
    await alerts.restStarted(snapshot)
    expect(port.prompts).toBe(1)
    expect([...port.pending.keys()]).toEqual([restAlertId('w1')])
  })

  it('an unanswered prompt does not block the write beyond the bounded wait', async () => {
    const port = createFakeNotifications('undetermined')
    port.answer = () => new Promise(() => {})
    const clock = timers()
    const alerts = createRestAlerts({ port, setTimer: clock.setTimer, permissionWaitMs: 3_000 })
    const started = alerts.restStarted(snapshot)
    await flush()
    clock.advance(3_000)
    expect(await started).toBe('ask')
    expect(port.prompts).toBe(1)
  })

  it('a hung permission check is bounded too, on a rest start and on return', async () => {
    const port = createFakeNotifications('granted')
    port.permission = () => new Promise(() => {})
    const clock = timers()
    const alerts = createRestAlerts({ port, setTimer: clock.setTimer, permissionWaitMs: 3_000 })
    const started = alerts.restStarted(snapshot)
    const checked = alerts.permission()
    await flush()
    clock.advance(3_000)
    expect(await checked).toBe('ask')
    // The reconcile after it hits the same hung call and is abandoned at the job timeout.
    await flush()
    clock.advance(5_000)
    expect(await started).toBe('ask')
  })

  it('permission() reports the current state, so a change in Settings is picked up', async () => {
    const port = createFakeNotifications('denied')
    const alerts = createRestAlerts({ port, setTimer: timers().setTimer })
    expect(await alerts.permission()).toBe('off')
    port.os = 'granted'
    expect(await alerts.permission()).toBe('granted')
  })

  it('a timed-out job can never change the schedule afterwards', async () => {
    const clock = timers()
    const queue = createJobQueue({ timeoutMs: 1_000, setTimer: clock.setTimer })
    const port = createFakeNotifications('granted')
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow = queue.run(port, async (p) => {
      await gate
      await p.schedule({ id: restAlertId('w1'), fireAtMs: T, title: 'Rest over', body: '' })
    })
    await flush()
    clock.advance(1_000)
    expect(await slow).toBe('timeout')
    // The next job runs; then the slow one wakes up and tries to schedule: it is ignored.
    expect(await queue.run(port, async (p) => p.cancel('x'))).toBe('done')
    release()
    await flush()
    expect(port.pending.size).toBe(0)
  })

  it('jobs run one after another', async () => {
    const queue = createJobQueue({ timeoutMs: 1_000, setTimer: timers().setTimer })
    const port = createFakeNotifications()
    const order: string[] = []
    const a = queue.run(port, async () => {
      await flush()
      order.push('a')
    })
    const b = queue.run(port, async () => {
      order.push('b')
    })
    await Promise.all([a, b])
    expect(order).toEqual(['a', 'b'])
  })

  it('denied shows the alerts-off notice once per session', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    expect(alertsOffNotice(store, 'w1', 'granted')).toBe(false)
    expect(alertsOffNotice(store, 'w1', 'off')).toBe(true)
    expect(alertsOffNotice(store, 'w1', 'off')).toBe(false)
    expect(alertsOffNotice(store, 'w2', 'off')).toBe(true)
  })

  it('a failing native call never throws out of reconcile or restStarted', async () => {
    const port = createFakeNotifications('granted')
    port.scheduled = async () => {
      throw new Error('native')
    }
    const alerts = createRestAlerts({ port, setTimer: timers().setTimer })
    await expect(alerts.reconcile(snapshot)).resolves.toBeUndefined()
    await expect(alerts.restStarted(snapshot)).resolves.toBe('granted')
  })
})

describe('rest alert snapshot from the session (S4, S5)', () => {
  it('names what is next, and wants nothing once the session is finished', () => {
    let s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH, restSeconds: 60 }])
    s = withSettings(s, {})
    const workoutId = start(s.engine, routineId)
    const [a] = setIds(s.engine, workoutId) as [string]
    const now = at('18:35:00')
    completeSet(
      s.engine,
      a,
      { load: { value: 80, unit: 'kg' }, reps: 5 },
      {
        now,
        store: s.store,
        confirmed: true,
      },
    )
    const snap = alertSnapshotOf(s.engine.view(), s.store, Date.parse(now))
    expect(snap.openWorkoutId).toBe(workoutId)
    expect(snap.desired).toMatchObject({
      id: restAlertId(workoutId),
      fireAtMs: Date.parse(now) + 60_000,
      body: 'Next: Barbell Bench Press - Medium Grip, set 2',
    })
    // Step 9d: the Live Activity shows the same rest and the same next set.
    expect(snap.activity).toEqual({
      status: 'resting',
      fromMs: Date.parse(now),
      endsAtMs: Date.parse(now) + 60_000,
      pausedText: '',
      next: 'Next: Barbell Bench Press - Medium Grip, set 2',
    })
    finishWorkout(s.engine, workoutId, { now: at('18:36:00'), store: s.store })
    expect(alertSnapshotOf(s.engine.view(), s.store, Date.parse(now))).toEqual({
      desired: null,
      openWorkoutId: null,
      activity: null,
    })
  })
})
