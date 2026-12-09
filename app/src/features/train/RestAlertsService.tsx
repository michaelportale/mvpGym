import { useEffect } from 'react'
import { AppState, Linking } from 'react-native'
import { useView } from '../../app-context.tsx'
import { installForegroundHandler, onAlertTapped } from '../../native/expo-notifications.ts'
import { useNav } from '../../nav/nav-context.ts'
import { isRestActivityUrl } from './rest-activity.ts'
import { foregroundPresentation, isRestAlert } from './rest-alerts.ts'
import { activeWorkoutId } from './session-model.ts'
import { useRestAlerts } from './use-train.ts'

/**
 * Always mounted while signed in (S5): reconciles rest alerts at launch, on every return to the
 * foreground and whenever the open session changes (finish or discard clears delivered alerts),
 * keeps alerts quiet while the app is active, and opens Train when a rest alert or the rest Live
 * Activity is tapped. A
 * stale alert lands on Train's safe current state and never revives a finished session.
 */
export function RestAlertsService() {
  const nav = useNav()
  const { alerts, snapshot } = useRestAlerts()
  const openId = activeWorkoutId(useView())

  useEffect(() => {
    try {
      installForegroundHandler(() => foregroundPresentation(AppState.currentState ?? 'unknown'))
    } catch {
      // Notifications unavailable: the workout works fully without them.
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconcile when the open session changes
  useEffect(() => {
    void alerts.reconcile(snapshot)
  }, [alerts, openId])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void alerts.reconcile(snapshot)
    })
    let off = () => {}
    try {
      off = onAlertTapped((id) => {
        if (isRestAlert(id)) nav.switchTab('train')
      })
    } catch {
      // No native module: nothing to listen to.
    }
    // Step 9d: a tap on the rest Live Activity opens Train, like a tap on the rest alert.
    const openTrain = (url: string | null | undefined) => {
      if (isRestActivityUrl(url)) nav.switchTab('train')
    }
    void Linking.getInitialURL()
      .then(openTrain)
      .catch(() => {})
    const links = Linking.addEventListener('url', ({ url }) => openTrain(url))
    return () => {
      sub.remove()
      links.remove()
      off()
    }
  }, [alerts, snapshot, nav])

  return null
}
