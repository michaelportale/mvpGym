// Native wiring only: nothing here runs under Vitest. Adapts expo-notifications to the port in
// notifications.ts: date-triggered local alerts (no push, D24), no badge, the system's default
// sound as the one neutral tone (D34), and a foreground handler that stays quiet while the app is
// active (the in-app rest end and its haptic cover it).
import {
  addNotificationResponseReceivedListener,
  cancelScheduledNotificationAsync,
  dismissNotificationAsync,
  getAllScheduledNotificationsAsync,
  getPermissionsAsync,
  getPresentedNotificationsAsync,
  requestPermissionsAsync,
  SchedulableTriggerInputTypes,
  scheduleNotificationAsync,
  setNotificationHandler,
} from 'expo-notifications'
import type { NotificationsPort, OsPermission } from './notifications.ts'

const osPermission = (status: string): OsPermission =>
  status === 'granted' ? 'granted' : status === 'denied' ? 'denied' : 'undetermined'

export function createExpoNotifications(): NotificationsPort {
  return {
    permission: async () => osPermission((await getPermissionsAsync()).status),
    requestPermission: async () =>
      osPermission(
        (await requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true } })).status,
      ),
    async schedule(alert) {
      await scheduleNotificationAsync({
        identifier: alert.id,
        content: {
          title: alert.title,
          body: alert.body,
          sound: 'default',
          data: { fireAtMs: alert.fireAtMs },
        },
        trigger: { type: SchedulableTriggerInputTypes.DATE, date: alert.fireAtMs },
      })
    },
    cancel: (id) => cancelScheduledNotificationAsync(id),
    async scheduled() {
      return (await getAllScheduledNotificationsAsync()).map((request) => {
        const at = request.content.data?.fireAtMs
        return { id: request.identifier, fireAtMs: typeof at === 'number' ? at : null }
      })
    },
    presented: async () =>
      (await getPresentedNotificationsAsync()).map((n) => n.request.identifier),
    dismiss: (id) => dismissNotificationAsync(id),
  }
}

/**
 * Installs the foreground handler once: `present(appState)` decides (rest-alerts.ts
 * foregroundPresentation), so an active app shows nothing and an inactive one presents.
 */
export function installForegroundHandler(present: () => boolean): void {
  setNotificationHandler({
    handleNotification: async () => {
      const show = present()
      return {
        shouldShowBanner: show,
        shouldShowList: show,
        shouldPlaySound: show,
        shouldSetBadge: false,
      }
    },
  })
}

/** Calls `onOpen` with the alert's id when the user taps a notification; returns the unsubscribe. */
export function onAlertTapped(onOpen: (id: string) => void): () => void {
  const sub = addNotificationResponseReceivedListener((response) =>
    onOpen(response.notification.request.identifier),
  )
  return () => sub.remove()
}
