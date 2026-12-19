import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost } from '../app-context.tsx'
import { spacing } from '../theme/tokens.ts'
import { Button, Screen, Text, TextField, useLatest } from '../ui/index.ts'
import { compactCode, PASSWORD_RULE, SETUP_ERRORS, setupProblem } from './setup-form.ts'

const ERRORS = {
  bad_credentials: 'Wrong login or password.',
  offline: 'Cannot reach the server. Check Tailscale and try again.',
  other_account: 'This phone holds another account’s training. Sign in as that account.',
  not_saved: 'This phone could not save the sign-in. Try again.',
} as const

/** iOS suggests a strong password that meets the server's minimum. */
const PASSWORD_RULES = 'minlength: 15;'

/** Sign in, or (for a person the operator invited) choose a first password with a setup code. */
export function LoginScreen() {
  const [settingUp, setSettingUp] = useState(false)
  // Each form owns its fields, so switching forms drops whatever was typed, passwords included.
  return (
    <Screen title="mvpGym">
      {settingUp ? (
        <SetupForm onBack={() => setSettingUp(false)} />
      ) : (
        <SignInForm onSetUp={() => setSettingUp(true)} />
      )}
    </Screen>
  )
}

function SignInForm({ onSetUp }: { onSetUp: () => void }) {
  const host = useHost()
  const announcer = useAnnouncer()
  // Sign in reads the latest text: fast typing then Sign in loses nothing.
  const [login, setLogin, latestLogin] = useLatest('')
  const [password, setPassword, latestPassword] = useLatest('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    const name = latestLogin()
    const secret = latestPassword()
    if (busy || name === '' || secret === '') return
    setBusy(true)
    setError(null)
    // Whatever happens, the form is released: a stuck Sign in cannot be retried.
    const result = await host
      .signIn(name.trim(), secret)
      .catch(() => 'not_saved' as const)
      .finally(() => setBusy(false))
    if (result === 'ok') {
      setPassword('')
      return
    }
    setError(ERRORS[result])
    announcer.failure(ERRORS[result])
  }

  return (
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
      <Button variant="secondary" title="I have a setup code" onPress={onSetUp} disabled={busy} />
    </View>
  )
}

function SetupForm({ onBack }: { onBack: () => void }) {
  const host = useHost()
  const announcer = useAnnouncer()
  // Create password reads the latest text of every field, like Sign in.
  const [login, setLogin, latestLogin] = useLatest('')
  const [code, setCode, latestCode] = useLatest('')
  const [password, setPassword, latestPassword] = useLatest('')
  const [repeat, setRepeat, latestRepeat] = useLatest('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function fail(message: string) {
    setError(message)
    announcer.failure(message)
  }

  async function submit() {
    if (busy) return
    const form = {
      login: latestLogin(),
      code: latestCode(),
      password: latestPassword(),
      repeat: latestRepeat(),
    }
    const problem = setupProblem(form)
    if (problem !== null) return fail(problem)
    setBusy(true)
    setError(null)
    // Whatever happens, the form is released, so Back to sign in always works. The host
    // answers every case it knows; the catch is for one nobody foresaw, where trying to sign
    // in is the way to find out whether the password was set.
    const result = await host
      .setUp(form.login.trim(), compactCode(form.code), form.password)
      .catch(() => 'not_saved' as const)
      .finally(() => setBusy(false))
    // Once the server has taken the password it never stays in state. `other_account` and
    // `not_saved` are that case too: the password is set, and only this phone has no session.
    if (result === 'ok' || result === 'other_account' || result === 'not_saved') {
      setPassword('')
      setRepeat('')
    }
    if (result === 'ok') return
    fail(result === 'offline' ? ERRORS.offline : SETUP_ERRORS[result])
  }

  return (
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
        label="Setup code"
        autoCapitalize="characters"
        autoCorrect={false}
        textContentType="none"
        value={code}
        onChangeText={setCode}
        returnKeyType="next"
      />
      <View style={styles.hinted}>
        <TextField
          label="New password"
          secureTextEntry
          textContentType="newPassword"
          passwordRules={PASSWORD_RULES}
          accessibilityHint={PASSWORD_RULE}
          value={password}
          onChangeText={setPassword}
          returnKeyType="next"
        />
        <Text
          variant="secondary"
          tone="secondary"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {PASSWORD_RULE}
        </Text>
      </View>
      <TextField
        label="Repeat password"
        secureTextEntry
        textContentType="newPassword"
        passwordRules={PASSWORD_RULES}
        value={repeat}
        onChangeText={setRepeat}
        onSubmitEditing={submit}
        returnKeyType="go"
      />
      {error !== null && (
        <Text variant="secondary" tone="danger">
          {error}
        </Text>
      )}
      <Button
        title={busy ? 'Creating password…' : 'Create password'}
        onPress={submit}
        disabled={busy}
      />
      <Button variant="secondary" title="Back to sign in" onPress={onBack} disabled={busy} />
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  hinted: { gap: spacing.xs },
})
