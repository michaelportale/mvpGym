// Local reminders on this phone (F11, D24 local only, D34 one neutral tone): the settings live in
// device prefs, the plan comes from core's planReminders, and the port schedules it. Permission
// is asked only when the owner turns reminders on, never at launch or on a reschedule.
import {
  DEFAULT_REMINDER_SETTINGS,
  isReminderTime,
  openWorkoutId,
  planReminders,
  planRow,
  type ReminderInput,
  type ReminderSettings,
  type RowReader,
  rescheduleDiff,
} from '@gym-next/core'
import type { NotificationsPort, OsPermission } from '../../native/notifications.ts'
import type { DevicePrefs } from '../../storage/device-prefs.ts'

export function readReminderSettings(prefs: DevicePrefs): ReminderSettings {
  try {
    const saved = JSON.parse(prefs.get('reminders') ?? 'null') as Partial<ReminderSettings> | null
    if (
      saved !== null &&
      typeof saved.on === 'boolean' &&
      typeof saved.nudge === 'boolean' &&
      typeof saved.time === 'string' &&
      isReminderTime(saved.time)
    )
      return { on: saved.on, time: saved.time, nudge: saved.nudge }
  } catch {
    // A damaged value falls back to the defaults below.
  }
  return { ...DEFAULT_REMINDER_SETTINGS }
}

export function saveReminderSettings(prefs: DevicePrefs, settings: ReminderSettings): void {
  prefs.set('reminders', JSON.stringify(settings))
}

/** Asks the system only when it has not been asked; resolves with the answer. */
export async function turnRemindersOn(port: NotificationsPort): Promise<OsPermission> {
  const now = await port.permission()
  return now === 'undetermined' ? port.requestPermission() : now
}

/** Replaces the scheduled reminder and nudge alerts with the current plan. Never prompts. */
export async function rescheduleReminders(
  port: NotificationsPort,
  input: ReminderInput,
): Promise<void> {
  const allowed = (await port.permission()) === 'granted'
  const planned = allowed ? planReminders(input) : []
  const scheduled = await port.scheduled()
  const { cancel, schedule } = rescheduleDiff(
    scheduled.map((a) => a.id),
    planned,
  )
  for (const id of cancel) await port.cancel(id)
  for (const alert of schedule)
    await port.schedule({
      id: alert.id,
      fireAtMs: alert.fireAtMs,
      title: alert.title,
      body: alert.body,
    })
}

export interface ReminderStore {
  get(): ReminderSettings
  set(settings: ReminderSettings): void
  /** Fires after each set, so the service reschedules at once. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void
}

export function createReminderStore(prefs: DevicePrefs): ReminderStore {
  const listeners = new Set<() => void>()
  return {
    get: () => readReminderSettings(prefs),
    set(settings) {
      saveReminderSettings(prefs, settings)
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** The planner's input from the synced rows; null until the plan row has arrived. */
export function reminderInputOf(
  view: RowReader,
  settings: ReminderSettings,
  nowMs: number,
  offsetOn: (day: string) => number,
): ReminderInput | null {
  const row = view.list('plan')[0]
  if (row === undefined) return null
  const workouts = view.list('workouts').map((w) => ({
    id: w.id,
    routineId: typeof w.routineId === 'string' ? w.routineId : null,
    startedAt: String(w.startedAt),
    endedAt: typeof w.endedAt === 'string' ? w.endedAt : null,
  }))
  return {
    plan: planRow.parse(row),
    routines: view.list('routines').map((r) => ({ id: r.id, name: String(r.name) })),
    workouts,
    settings,
    nowMs,
    offsetOn,
    activeWorkoutId: openWorkoutId(workouts),
  }
}
