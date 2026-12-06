import { StatusBar } from 'expo-status-bar'
import { useEffect, useState } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { AppProvider } from './src/app-context.tsx'
import { Navigator } from './src/nav/Navigator.tsx'
import { createAppHost } from './src/platform.ts'
import { LoginScreen } from './src/screens/LoginScreen.tsx'
import { useSyncStatus } from './src/sync/use-sync-status.ts'
import { colors } from './src/theme/tokens.ts'

export default function App() {
  const [host] = useState(createAppHost)
  const status = useSyncStatus(host)

  useEffect(() => {
    host.requestSync()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') host.foreground()
    })
    return () => sub.remove()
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
