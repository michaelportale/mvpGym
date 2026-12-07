import { StatusBar } from 'expo-status-bar'
import { useEffect, useState } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { AppProvider } from './src/app-context.tsx'
import { startHealthTriggers } from './src/features/health/health-triggers.ts'
import { holdExpoSplash } from './src/native/expo-splash.ts'
import { bootBehindSplash } from './src/native/splash.ts'
import { Navigator } from './src/nav/Navigator.tsx'
import { appHealth, createAppHost } from './src/platform.ts'
import { LoginScreen } from './src/screens/LoginScreen.tsx'
import { useSyncStatus } from './src/sync/use-sync-status.ts'
import { colors } from './src/theme/tokens.ts'

// At module scope, before the first render (expo-splash-screen's advice). The splash goes once
// App's first frame has committed (the effect below), when boot throws, or at the failsafe.
const splash = holdExpoSplash()

export default function App() {
  // Boot: open the SQLite replica and build the sync host, both synchronous.
  const [host] = useState(() => bootBehindSplash(splash, createAppHost))
  const status = useSyncStatus(host)

  useEffect(() => {
    splash.release()
  }, [])

  useEffect(() => {
    host.requestSync()
    const health = appHealth(host)
    const triggers =
      health === null
        ? null
        : startHealthTriggers({
            run: health.run,
            subscribe: host.subscribe,
            setTimer: (fn, ms) => setTimeout(fn, ms),
            clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
            now: () => Date.now(),
          })
    triggers?.foreground()
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      // Order does not matter: the Health pass runs on its own, and a weigh-in it imports
      // requests its own sync through the engine's mutate (B2).
      triggers?.foreground()
      host.foreground()
    })
    return () => {
      sub.remove()
      triggers?.stop()
    }
  }, [host])

  return (
    <SafeAreaProvider>
      <AppProvider host={host}>
        <View style={styles.container}>
          {status.state === 'signed_out' || status.state === 'unbound' ? (
            <LoginScreen />
          ) : (
            <Navigator />
          )}
        </View>
        <StatusBar style="light" />
      </AppProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
})
