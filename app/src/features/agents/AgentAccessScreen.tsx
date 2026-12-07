import { useCallback, useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useNow } from '../../app-context.tsx'
import { shareText } from '../../native/share.ts'
import { appApi } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import {
  Button,
  Card,
  Chip,
  confirm,
  Empty,
  ListRow,
  Screen,
  Sheet,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import {
  COACH_PRESET,
  createToken,
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_CHOICES,
  listTokens,
  revokeToken,
  SCOPE_CHOICES,
  scopeWords,
  type TokenSummary,
  tokenFormError,
  tokenState,
} from './tokens-model.ts'

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; tokens: TokenSummary[] }
  | { kind: 'failed'; message: string }

/** Settings > Agent access (F8): tokens for an agent such as an MCP coach. */
export function AgentAccessScreen() {
  const now = useNow(60_000)
  const announcer = useAnnouncer()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [creating, setCreating] = useState(false)
  // The new secret lives only in this screen's memory until it is dismissed.
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null)
  const offset = deviceOffset(now)

  const refresh = useCallback(() => {
    void listTokens(appApi()).then(setLoad)
  }, [])
  useEffect(refresh, [refresh])

  async function revoke(t: TokenSummary) {
    const ok = await confirm({
      title: `Revoke ${t.name}?`,
      message: 'An agent using it stops working at once. This cannot be undone.',
      confirmLabel: 'Revoke',
      destructive: true,
    })
    if (!ok) return
    const result = await revokeToken(appApi(), t.id)
    if (result.kind === 'done') announcer.success(`${t.name} revoked`)
    else announcer.failure(result.message)
    refresh()
  }

  return (
    <Screen title="Agent access">
      <Text tone="secondary">
        A token lets an agent, such as your own Claude through MCP, read or change your training
        with the permissions you pick. Every token expires, and you can revoke it at any time.
      </Text>
      {secret !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            {`Token for ${secret.name}`}
          </Text>
          <Text>
            This is the only time it is shown. It is not saved on this phone. Copy it into your
            agent now: select the text, or use Share and choose Copy.
          </Text>
          <Text selectable>{secret.value}</Text>
          <Button variant="secondary" title="Share" onPress={() => void shareText(secret.value)} />
          <Button title="Done, hide it" onPress={() => setSecret(null)} />
        </Card>
      )}
      <Button title="Create token" onPress={() => setCreating(true)} />
      {load.kind === 'loading' && <Text tone="secondary">Loading tokens…</Text>}
      {load.kind === 'failed' && (
        <Empty
          title="Tokens not loaded"
          message={load.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {load.kind === 'ok' && load.tokens.length === 0 && (
        <Empty title="No tokens" message="Create one when you connect an agent." />
      )}
      {load.kind === 'ok' &&
        load.tokens.map((t) => {
          const state = tokenState(t, now)
          return (
            <Card key={t.id}>
              <Text variant="headline">{t.name}</Text>
              <Text tone="secondary">{scopeWords(t.scopes)}</Text>
              <ListRow title="Created" value={whenText(t.createdAt, offset)} />
              <ListRow
                title="Last used"
                value={t.lastUsedAt === null ? 'Never' : whenText(t.lastUsedAt, offset)}
              />
              <ListRow
                title={state === 'active' ? 'Expires' : state === 'expired' ? 'Expired' : 'Revoked'}
                value={whenText(
                  state === 'revoked' ? (t.revokedAt as string) : t.expiresAt,
                  offset,
                )}
              />
              {state === 'active' && (
                <Button
                  variant="destructive"
                  title={`Revoke ${t.name}`}
                  onPress={() => void revoke(t)}
                />
              )}
            </Card>
          )
        })}
      <CreateTokenSheet
        visible={creating}
        onClose={() => setCreating(false)}
        onCreated={(name, value) => {
          setCreating(false)
          setSecret({ name, value })
          announcer.success(`Token ${name} created`)
          refresh()
        }}
      />
    </Screen>
  )
}

function CreateTokenSheet({
  visible,
  onClose,
  onCreated,
}: {
  visible: boolean
  onClose: () => void
  onCreated: (name: string, secret: string) => void
}) {
  // Create reads the latest fields: fast typing then Create loses nothing.
  const [name, setName, latestName] = useLatest('Coach')
  const [scopes, setScopes, latestScopes] = useLatest<readonly string[]>(COACH_PRESET)
  const [days, setDays, latestDays] = useLatest(String(DEFAULT_EXPIRY_DAYS))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function create() {
    const form = { name: latestName(), scopes: latestScopes(), expiresInDays: Number(latestDays()) }
    const invalid = tokenFormError(form)
    if (invalid !== null) {
      setError(invalid)
      return
    }
    setBusy(true)
    const result = await createToken(appApi(), form)
    setBusy(false)
    if (result.kind === 'failed') {
      setError(result.message)
      return
    }
    setError(null)
    onCreated(result.token.name, result.secret)
  }

  return (
    <Sheet visible={visible} title="New agent token" onClose={onClose}>
      <View style={styles.sheet}>
        <TextField label="Name" value={name} onChangeText={setName} autoCorrect={false} />
        <Button
          variant="secondary"
          title="Coach preset: read training, change routines"
          onPress={() => setScopes(COACH_PRESET)}
        />
        <Text variant="caption" tone="secondary">
          Permissions
        </Text>
        {SCOPE_CHOICES.map((choice) => (
          <ListRow
            key={choice.scope}
            title={choice.title}
            selected={scopes.includes(choice.scope)}
            onPress={() =>
              setScopes((prev) =>
                prev.includes(choice.scope)
                  ? prev.filter((s) => s !== choice.scope)
                  : [...prev, choice.scope],
              )
            }
          />
        ))}
        <Text variant="caption" tone="secondary">
          Expires after
        </Text>
        <View style={styles.chips}>
          {EXPIRY_CHOICES.map((d) => (
            <Chip
              key={d}
              label={`${d} days`}
              selected={days === String(d)}
              onPress={() => setDays(String(d))}
            />
          ))}
        </View>
        <TextField
          label="Or days until it expires (1 to 365)"
          value={days}
          onChangeText={setDays}
          keyboardType="number-pad"
        />
        {error !== null && (
          <Text tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        )}
        <Button
          title={busy ? 'Creating…' : 'Create token'}
          disabled={busy}
          onPress={() => void create()}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  sheet: { gap: spacing.sm, paddingBottom: spacing.lg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
