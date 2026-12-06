import { DEFAULT_REMINDER_SETTINGS, planRow } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { createFakeNotifications } from '../../native/notifications.ts'
import { createDevicePrefs } from '../../storage/device-prefs.ts'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import {
  createReminderStore,
  readReminderSettings,
  reminderInputOf,
  rescheduleReminders,
  saveReminderSettings,
  turnRemindersOn,
} from './reminders-model.ts'

const USER = '019adc00-0000-7000-8000-000000000001'
const PUSH = '019adc00-0000-7000-8000-000000000002'
const plan = planRow.parse({
  id: USER,
  mode: 'week',
  week: { mon: PUSH, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
})
const base = {
  plan,
  routines: [{ id: PUSH, name: 'Push' }],
  workouts: [],
  nowMs: Date.parse('2026-12-05T09:00:00Z'),
  offsetOn: () => 0,
  activeWorkoutId: null,
}

describe('reminders on the phone', () => {
  it('settings are off by default and round-trip on this phone', () => {
    const prefs = createDevicePrefs(nodeSqlDb(':memory:'))
    expect(readReminderSettings(prefs)).toEqual(DEFAULT_REMINDER_SETTINGS)
    saveReminderSettings(prefs, { on: true, time: '07:30', nudge: true })
    expect(readReminderSettings(prefs)).toEqual({ on: true, time: '07:30', nudge: true })
    prefs.set('reminders', '{"on":true,"time":"99:99"}') // damaged: back to defaults
    expect(readReminderSettings(prefs)).toEqual(DEFAULT_REMINDER_SETTINGS)
  })

  it('reschedule replaces, never duplicates, and leaves rest alerts alone', async () => {
    const port = createFakeNotifications('granted')
    port.pending.set('rest:w1', { id: 'rest:w1', fireAtMs: 1, title: 'Rest', body: '' })
    port.pending.set('reminder:2026-11-30', {
      id: 'reminder:2026-11-30',
      fireAtMs: 1,
      title: 'x',
      body: '',
    })
    const settings = { on: true, time: '18:00', nudge: true }
    await rescheduleReminders(port, { ...base, settings })
    await rescheduleReminders(port, { ...base, settings })
    expect([...port.pending.keys()].sort()).toEqual([
      'nudge:2026-12-07',
      'nudge:2026-12-14',
      'reminder:2026-12-07',
      'reminder:2026-12-14',
      'rest:w1',
    ])
    // Turning reminders off cancels ours only.
    await rescheduleReminders(port, { ...base, settings: { ...settings, on: false } })
    expect([...port.pending.keys()]).toEqual(['rest:w1'])
  })

  it('without permission nothing is scheduled and nothing is asked', async () => {
    const port = createFakeNotifications('undetermined')
    await rescheduleReminders(port, {
      ...base,
      settings: { on: true, time: '18:00', nudge: false },
    })
    expect(port.prompts).toBe(0)
    expect(port.pending.size).toBe(0)
  })

  it('permission is asked only when reminders are turned on', async () => {
    const port = createFakeNotifications('undetermined')
    port.answer = async () => 'denied'
    expect(await turnRemindersOn(port)).toBe('denied')
    expect(port.prompts).toBe(1)
    const granted = createFakeNotifications('granted')
    expect(await turnRemindersOn(granted)).toBe('granted')
    expect(granted.prompts).toBe(0)
  })
})

describe('reminder settings store', () => {
  it('notifies subscribers when the settings change', () => {
    const store = createReminderStore(createDevicePrefs(nodeSqlDb(':memory:')))
    let calls = 0
    const off = store.subscribe(() => {
      calls += 1
    })
    store.set({ on: true, time: '07:00', nudge: false })
    expect(store.get()).toEqual({ on: true, time: '07:00', nudge: false })
    expect(calls).toBe(1)
    off()
    store.set({ on: false, time: '07:00', nudge: false })
    expect(calls).toBe(1)
  })
})

describe('reminderInputOf', () => {
  it('reads plan, routines and workouts from the view; null before the plan syncs', () => {
    const rows: Record<string, Record<string, unknown>[]> = {
      plan: [],
      routines: [{ id: PUSH, name: 'Push' }],
      workouts: [
        { id: 'w1', routineId: PUSH, startedAt: '2026-12-05T08:00:00+00:00', endedAt: null },
      ],
    }
    const view = {
      read: () => undefined,
      readArchived: () => undefined,
      list: (table: string) => (rows[table] ?? []) as never,
    }
    const settings = { on: true, time: '18:00', nudge: false }
    expect(reminderInputOf(view, settings, base.nowMs, () => 0)).toBeNull()
    rows.plan = [plan as unknown as Record<string, unknown>]
    const input = reminderInputOf(view, settings, base.nowMs, () => 0)
    expect(input?.routines).toEqual([{ id: PUSH, name: 'Push' }])
    expect(input?.activeWorkoutId).toBe('w1')
    expect(input?.workouts).toHaveLength(1)
  })
})
