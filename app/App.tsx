import { StatusBar } from 'expo-status-bar'
import { StyleSheet, Text, View } from 'react-native'
import { coreSmoke } from './src/core-smoke.ts'

function smokeText(): string {
  try {
    return JSON.stringify(coreSmoke(), null, 2)
  } catch (error) {
    return `core smoke failed: ${String(error)}`
  }
}

export default function App() {
  return (
    <View style={styles.container}>
      <Text testID="core-smoke">{smokeText()}</Text>
      <StatusBar style="auto" />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
})
