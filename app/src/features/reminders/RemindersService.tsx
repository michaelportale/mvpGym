import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { useView } from '../../app-context.tsx'
import { onAlertTapped } from '../../native/expo-notifications.ts'
import { useNav } from '../../nav/nav-context.ts'
import { appNotifications, appReminderStore } from '../../platform.ts'
import { deviceOffset } from '../../time-words.ts'
import { reminderInputOf, rescheduleReminders } from './reminders-model.ts'

const RESCHEDULE_DELAY_MS = 1500
const offsetOn = (day: string) => deviceOffset(Date.parse(`${day}T12:00:00`))

/**
 * Always mounted while signed in (F11): replans the next 14 days of local reminders whenever the
 * synced data changes (every sync and schedule edit), the settings change or the app returns to
 * the foreground. A tapped reminder opens Today. Never asks for permission.
 */
export function RemindersService() {
  const view = useView()
  const nav = useNav()
  const [version, setVersion] = useState(0)

  useEffect(() => appReminderStore().subscribe(() => setVersion((v) => v + 1)), [])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setVersion((v) => v + 1)
    })
    let off = () => {}
    try {
      off = onAlertTapped((id) => {
        if (id.startsWith('reminder:') || id.startsWith('nudge:')) nav.switchTab('today')
      })
    } catch {
      // No native module: nothing to listen to.
    }
    return () => {
      sub.remove()
      off()
    }
  }, [nav])

  // biome-ignore lint/correctness/useExhaustiveDependencies: replan on data or settings changes
  useEffect(() => {
    const timer = setTimeout(() => {
      const input = reminderInputOf(view, appReminderStore().get(), Date.now(), offsetOn)
      if (input === null) return
      void rescheduleReminders(appNotifications(), input).catch(() => {
        // Notifications unavailable: training works fully without reminders.
      })
    }, RESCHEDULE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [view, version])

  return null
}
