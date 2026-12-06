import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost } from '../app-context.tsx'
import { spacing } from '../theme/tokens.ts'
import { Button, Screen, Text, TextField } from '../ui/index.ts'

const ERRORS = {
  bad_credentials: 'Wrong login or password.',
  offline: 'Cannot reach the server. Check Tailscale and try again.',
  other_account: 'This phone holds another account’s training. Sign in as that account.',
} as const

export function LoginScreen() {
  const host = useHost()
  const announcer = useAnnouncer()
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
    if (result === 'ok') {
      setPassword('')
      return
    }
    setError(ERRORS[result])
    announcer.failure(ERRORS[result])
  }

  return (
    <Screen title="mvpGym">
      <View style={styles.form}>
        <TextField
          label="Login"
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="username"
          value={login}
          onChangeText={setLogin}
          returnKeyType="next"
        />
        <TextField
          label="Password"
          secureTextEntry
          textContentType="password"
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={submit}
          returnKeyType="go"
        />
        {error !== null && (
          <Text variant="secondary" tone="danger">
            {error}
          </Text>
        )}
        <Button
          title={busy ? 'Signing in…' : 'Sign in'}
          onPress={submit}
          disabled={busy || login === '' || password === ''}
        />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
})
