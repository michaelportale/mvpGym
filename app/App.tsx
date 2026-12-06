import { StatusBar } from 'expo-status-bar'
import { useEffect, useState } from 'react'
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import { SyncBadge } from './src/components/SyncBadge.tsx'
import { coreSmoke } from './src/core-smoke.ts'
import { createAppHost } from './src/platform.ts'
import { LoginScreen } from './src/screens/LoginScreen.tsx'
import { useSyncStatus } from './src/sync/use-sync-status.ts'

function smokeText(): string {
  try {
    return JSON.stringify(coreSmoke(), null, 2)
  } catch (error) {
    return `core smoke failed: ${String(error)}`
  }
}

export default function App() {
  const [host] = useState(createAppHost)
  const status = useSyncStatus(host)

  useEffect(() => {
    host.requestSync()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') host.requestSync()
    })
    return () => sub.remove()
  }, [host])

  return (
    <View style={styles.container}>
      {status.state === 'signed_out' ? (
        <LoginScreen host={host} />
      ) : (
        <View style={styles.home}>
          <SyncBadge host={host} />
          <Text testID="core-smoke">{smokeText()}</Text>
          <Pressable accessibilityRole="button" onPress={() => host.signOut()}>
            <Text style={styles.link}>Sign out</Text>
          </Pressable>
        </View>
      )}
      <StatusBar style="auto" />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  home: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 },
  link: { color: '#0060df', fontSize: 15 },
})
