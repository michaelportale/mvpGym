// Small hooks shared by the Train screens.
import { useCallback, useEffect, useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useNow, useView } from '../../app-context.tsx'
import { createExpoKeepAwake } from '../../native/expo-keep-awake.ts'
import { createExpoNotifications } from '../../native/expo-notifications.ts'
import { createExpoRestActivity } from '../../native/expo-rest-activity.ts'
import { useNav } from '../../nav/nav-context.ts'
import { createAppSessionStore } from '../../platform.ts'
import { accountFrom } from '../settings/account.ts'
import { deviceNow } from './clock.ts'
import { newRowId } from './ids.ts'
import { createRestActivity } from './rest-activity.ts'
import { alertSnapshotOf, createRestAlerts, type RestAlerts } from './rest-alerts.ts'
import { type StartOutcome, startEmpty, startFromRoutine, tryStart } from './session-model.ts'
import type { SessionStore } from './session-store.ts'

export { newRowId }

let sessionStore: SessionStore | null = null

/** The device-local drafts and session UI store, opened once over the app's SQLite file. */
export function useSessionStore(): SessionStore {
  sessionStore ??= createAppSessionStore()
  return sessionStore
}

let restAlerts: RestAlerts | null = null

/** S5: the one rest-alert controller over the native notifications port. */
export function useRestAlerts(): {
  alerts: RestAlerts
  snapshot: () => ReturnType<typeof alertSnapshotOf>
} {
  const host = useHost()
  const store = useSessionStore()
  restAlerts ??= withRestActivity(
    createRestAlerts({
      port: createExpoNotifications(),
      setTimer: (fn, ms) => void setTimeout(fn, ms),
    }),
  )
  const snapshot = useCallback(
    () => alertSnapshotOf(host.engine.view(), store, Date.now()),
    [host, store],
  )
  return { alerts: restAlerts, snapshot }
}

type RestSnapshot = () => ReturnType<typeof alertSnapshotOf>

/**
 * Step 9d: the Live Activity follows the same moments as the rest alert (launch, foreground,
 * every rest change), so it is synced wherever the alert is reconciled. It is display only and
 * does not wait for, or depend on, the notification permission.
 */
function withRestActivity(alerts: RestAlerts): RestAlerts {
  const activity = createRestActivity(createExpoRestActivity())
  const sync = (snapshot: () => unknown) =>
    void activity.sync((snapshot as RestSnapshot)().activity ?? null)
  return {
    ...alerts,
    reconcile(snapshot) {
      sync(snapshot)
      return alerts.reconcile(snapshot)
    },
    restStarted(snapshot) {
      sync(snapshot)
      return alerts.restStarted(snapshot)
    },
  }
}

/** The settings unit loads are shown and entered in; kg until the settings row arrives. */
export function useUnit(): 'kg' | 'lb' {
  return accountFrom(useView().list('settings'))?.unit ?? 'kg'
}

/** Keeps the screen awake while `on` (a session is open), and releases it on unmount. */
export function useKeepAwake(on: boolean): void {
  const [keep] = useState(createExpoKeepAwake)
  useEffect(() => keep.set(on), [keep, on])
  useEffect(() => () => keep.set(false), [keep])
}

/**
 * Start a session and show it: Train's root shows the open session (D22). A start that did not
 * happen is announced here (with the write-failed haptic when it really failed); the caller
 * shows the returned message. `show` replaces going to Train at once, for a sheet that must close
 * first.
 */
export function useStartSession(show?: () => void) {
  const host = useHost()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const store = useSessionStore()
  const deps = { now: deviceNow, newId: newRowId, store }
  /** `start` reports whether it opened a session (false: it did something else, e.g. a chip). */
  function run(start: () => boolean): StartOutcome {
    let opened = false
    const outcome = tryStart(host.engine, () => {
      opened = start()
    })
    if (outcome.status === 'started') {
      if (opened) (show ?? (() => nav.switchTab('train')))()
      return outcome
    }
    if (outcome.status === 'failed') haptics.play('write-failed')
    announcer.failure(outcome.message)
    return outcome
  }
  return {
    run,
    fromRoutine: (routineId: string) =>
      run(() => {
        startFromRoutine(host.engine, routineId, deps)
        return true
      }),
    empty: () =>
      run(() => {
        startEmpty(host.engine, deps)
        return true
      }),
  }
}

/** Elapsed ms since `startedAt`, refreshed every second. */
export function useElapsed(startedAt: string): number {
  return Math.max(0, useNow(1000) - Date.parse(startedAt))
}
