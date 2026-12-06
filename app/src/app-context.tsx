import type { RowReader } from '@gym-next/core'
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { AccessibilityInfo } from 'react-native'
import { type Announcer, createAnnouncer } from './a11y/announce.ts'
import { readPreference } from './a11y/preferences.ts'
import { createExpoHaptics } from './native/expo-haptics.ts'
import type { Haptics } from './native/haptics.ts'
import { useNav } from './nav/nav-context.ts'
import type { EngineHost } from './sync/engine-host.ts'
import { createViewVersion, gateVersion, type ViewVersion } from './view-version.ts'

export interface A11yPrefs {
  reduceMotion: boolean
  reduceTransparency: boolean
}

interface AppContextValue {
  host: EngineHost
  prefs: A11yPrefs
  announcer: Announcer
  haptics: Haptics
  viewVersion: ViewVersion
}

const AppContext = createContext<AppContextValue | null>(null)

const NO_PREFS: A11yPrefs = { reduceMotion: false, reduceTransparency: false }

/** Reduce Motion / Reduce Transparency, live; "no preference" until (or unless) the OS answers. */
function useA11yPrefs(): A11yPrefs {
  const [prefs, setPrefs] = useState(NO_PREFS)
  useEffect(() => {
    let live = true
    const set = (patch: Partial<A11yPrefs>) => {
      if (live) setPrefs((prev) => ({ ...prev, ...patch }))
    }
    void readPreference(() => AccessibilityInfo.isReduceMotionEnabled()).then((on) =>
      set({ reduceMotion: on }),
    )
    void readPreference(() => AccessibilityInfo.isReduceTransparencyEnabled()).then((on) =>
      set({ reduceTransparency: on }),
    )
    const subs = [
      AccessibilityInfo.addEventListener('reduceMotionChanged', (on) =>
        set({ reduceMotion: on === true }),
      ),
      AccessibilityInfo.addEventListener('reduceTransparencyChanged', (on) =>
        set({ reduceTransparency: on === true }),
      ),
    ]
    return () => {
      live = false
      for (const sub of subs) sub.remove()
    }
  }, [])
  return prefs
}

export function AppProvider({ host, children }: { host: EngineHost; children: ReactNode }) {
  const prefs = useA11yPrefs()
  const [announcer] = useState(() =>
    createAnnouncer((text) => AccessibilityInfo.announceForAccessibility(text)),
  )
  const [haptics] = useState(createExpoHaptics)
  // App.tsx keeps one host for the app's life, so this subscription lives as long as it does.
  const [viewVersion] = useState(() => createViewVersion(host))
  const value = useMemo(
    () => ({ host, prefs, announcer, haptics, viewVersion }),
    [host, prefs, announcer, haptics, viewVersion],
  )
  return <AppContext value={value}>{children}</AppContext>
}

function useApp(): AppContextValue {
  const value = use(AppContext)
  if (value === null) throw new Error('useApp: wrap the tree in <AppProvider>')
  return value
}

export const useHost = (): EngineHost => useApp().host
export const usePrefs = (): A11yPrefs => useApp().prefs
export const useAnnouncer = (): Announcer => useApp().announcer
export const useHaptics = (): Haptics => useApp().haptics

/**
 * The engine's current view, re-rendering on every host notification (mutate, sync, discard)
 * while the screen is on screen; a hidden screen holds still until it shows again. The engine
 * caches the view, so reading it per render is cheap.
 */
export function useView(): RowReader {
  useViewVersion()
  return useApp().host.engine.view()
}

/**
 * The view version this screen sees, with the same re-rendering as `useView`. The cached view can
 * be the same object after a mutate, so a memo or effect over the view lists this as a dependency.
 */
export function useViewVersion(): number {
  const { viewVersion } = useApp()
  const { onScreen } = useNav()
  const gated = useMemo(() => gateVersion(viewVersion, onScreen), [viewVersion, onScreen])
  return useSyncExternalStore(gated.subscribe, gated.get)
}

/** `Date.now()`, refreshed every `intervalMs`. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}
