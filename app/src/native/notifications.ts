// Local notifications behind a port (S5, D24 local only, D34 one neutral tone). The app's rules
// (rest-alerts.ts) talk to this interface; expo-notifications.ts adapts the native module, and
// createFakeNotifications stands in for it under Vitest.

export type OsPermission = 'granted' | 'denied' | 'undetermined'

/** One local alert at a fixed time. The id is stable per purpose, so a new one replaces the old. */
export interface AlertRequest {
  id: string
  fireAtMs: number
  title: string
  body: string
}

export interface ScheduledAlert {
  id: string
  /** Null when the platform does not report a date trigger. */
  fireAtMs: number | null
}

export interface NotificationsPort {
  permission(): Promise<OsPermission>
  /** Shows the system prompt when undetermined; resolves with the answer. */
  requestPermission(): Promise<OsPermission>
  /** Schedules (or replaces, same id) a one-off alert: no badge, the system's default sound. */
  schedule(alert: AlertRequest): Promise<void>
  cancel(id: string): Promise<void>
  scheduled(): Promise<ScheduledAlert[]>
  /** Ids of alerts already delivered and still in Notification Centre. */
  presented(): Promise<string[]>
  dismiss(id: string): Promise<void>
}

export interface FakeNotifications extends NotificationsPort {
  /** What is scheduled now, by id. */
  pending: Map<string, AlertRequest>
  /** Delivered alerts still shown. */
  shown: Set<string>
  os: OsPermission
  /** How many times the system prompt was shown. */
  prompts: number
  /** What the prompt answers; a never-settling promise models an unanswered prompt. */
  answer: () => Promise<OsPermission>
}

/** An in-memory port for tests. Non-rest alerts can be added to `pending` and `shown` directly. */
export function createFakeNotifications(os: OsPermission = 'granted'): FakeNotifications {
  const fake: FakeNotifications = {
    pending: new Map(),
    shown: new Set(),
    os,
    prompts: 0,
    answer: async () => 'granted',
    permission: async () => fake.os,
    async requestPermission() {
      if (fake.os !== 'undetermined') return fake.os
      fake.prompts += 1
      fake.os = await fake.answer()
      return fake.os
    },
    async schedule(alert) {
      fake.pending.set(alert.id, alert)
    },
    async cancel(id) {
      fake.pending.delete(id)
    },
    scheduled: async () =>
      [...fake.pending.values()].map((a) => ({ id: a.id, fireAtMs: a.fireAtMs })),
    presented: async () => [...fake.shown],
    async dismiss(id) {
      fake.shown.delete(id)
    },
  }
  return fake
}
