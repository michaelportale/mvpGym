import { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { EngineHost } from '../sync/engine-host.ts'

const ERRORS = {
  bad_credentials: 'Wrong login or password.',
  offline: 'Cannot reach the server. Check Tailscale and try again.',
  other_account: 'This phone holds another account’s training. Sign in as that account.',
} as const

export function LoginScreen({ host }: { host: EngineHost }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (busy || login === '' || password === '') return
    setBusy(true)
    setError(null)
    const result = await host.signIn(login.trim(), password)
    setBusy(false)
    if (result !== 'ok') setError(ERRORS[result])
    else setPassword('')
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>mvpGym</Text>
      <TextInput
        style={styles.input}
        placeholder="Login"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="username"
        value={login}
        onChangeText={setLogin}
      />
      <TextInput
        style={styles.input}
        placeholder="Password"
        secureTextEntry
        textContentType="password"
        value={password}
        onChangeText={setPassword}
        onSubmitEditing={submit}
      />
      <Pressable
        accessibilityRole="button"
        style={[styles.button, busy && styles.busy]}
        onPress={submit}
        disabled={busy}
      >
        <Text style={styles.buttonText}>{busy ? 'Signing in…' : 'Sign in'}</Text>
      </Pressable>
      {error !== null && <Text style={styles.error}>{error}</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  title: { fontSize: 28, fontWeight: '700', marginBottom: 12 },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 12, fontSize: 17 },
  button: { backgroundColor: '#111', borderRadius: 8, padding: 14, alignItems: 'center' },
  busy: { opacity: 0.5 },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  error: { color: '#b00020', fontSize: 15 },
})
