// Native adapter for splash.ts. Kept apart so Vitest never loads the native module.
import { hideAsync, preventAutoHideAsync } from 'expo-splash-screen'
import { holdSplash, type Splash } from './splash.ts'

/** Call once at module scope, before the first render (the docs' advice). */
export function holdExpoSplash(): Splash {
  return holdSplash({ preventAutoHide: preventAutoHideAsync, hide: hideAsync }, (fn, ms) =>
    setTimeout(fn, ms),
  )
}
