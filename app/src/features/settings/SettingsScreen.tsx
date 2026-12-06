import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { appServerUrl } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Text, TextField } from '../../ui/index.ts'
import { HEALTH_UNAVAILABLE } from '../health/health-status.ts'
import { TrainPrefsCard } from '../train/TrainPrefsCard.tsx'
import {
  type Account,
  accountFrom,
  displayNameError,
  goalWeightOf,
  saveGoalWeight,
} from './account.ts'

const UNITS = [
  { unit: 'kg', title: 'Kilograms' },
  { unit: 'lb', title: 'Pounds' },
] as const

export function SettingsScreen() {
  const host = useHost()
  const view = useView()
  const account = accountFrom(view.list('settings'))
  return (
    <Screen title="Settings" sync>
      {account === null ? (
        <Empty title="Loading your account" message="Your settings arrive with the first sync." />
      ) : (
        <>
          <AccountCard account={account} />
          <GoalCard account={account} />
        </>
      )}
      <TrainPrefsCard />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Apple Health
        </Text>
        <ListRow title="Apple Health" value="Unavailable" />
        <Text tone="secondary">{HEALTH_UNAVAILABLE}</Text>
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Server
        </Text>
        <ListRow title="Address" value={appServerUrl()} />
      </Card>
      <Button
        variant="destructive"
        title="Sign out"
        accessibilityHint="Your training stays on this phone until you sign in again"
        onPress={async () => {
          const ok = await confirm({
            title: 'Sign out?',
            message: 'Training on this phone is kept and syncs when you sign in again.',
            confirmLabel: 'Sign out',
            destructive: true,
          })
          if (ok) host.signOut()
        }}
      />
    </Screen>
  )
}

function AccountCard({ account }: { account: Account }) {
  const host = useHost()
  const announcer = useAnnouncer()
  const [name, setName] = useState(account.displayName)
  const [error, setError] = useState<string | null>(null)
  // A sync that brings a new name replaces the draft.
  useEffect(() => setName(account.displayName), [account.displayName])

  function update(patch: Partial<Pick<Account, 'displayName' | 'unit'>>, done: string) {
    try {
      host.engine.mutate('updateSettings', { id: account.id, patch })
      setError(null)
      announcer.success(done)
    } catch {
      setError('Could not save that change.')
      announcer.failure('Could not save that change.')
    }
  }

  function saveName() {
    const trimmed = name.trim()
    const invalid = displayNameError(trimmed)
    if (invalid !== null) {
      setError(invalid)
      announcer.failure(invalid)
      return
    }
    if (trimmed !== account.displayName) update({ displayName: trimmed }, 'Display name saved')
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Account
      </Text>
      <TextField
        label="Display name"
        value={name}
        onChangeText={setName}
        onEndEditing={saveName}
        returnKeyType="done"
        autoCorrect={false}
        error={error}
      />
      <View style={styles.units}>
        <Text variant="caption" tone="secondary">
          Unit
        </Text>
        {UNITS.map(({ unit, title }) => (
          <ListRow
            key={unit}
            title={title}
            selected={account.unit === unit}
            onPress={() => {
              if (account.unit !== unit) update({ unit }, `Unit set to ${title.toLowerCase()}`)
            }}
          />
        ))}
      </View>
    </Card>
  )
}

/** D17: the goal weight drawn on Progress's body-weight chart; blank means no goal. */
function GoalCard({ account }: { account: Account }) {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const saved = goalWeightOf(view.list('settings'), account.unit)
  const [typed, setTyped] = useState(saved)
  const [error, setError] = useState<string | null>(null)
  // A sync (or a unit change) that brings a new goal replaces the draft.
  useEffect(() => setTyped(saved), [saved])

  function save() {
    if (typed.trim() === saved) return
    const result = saveGoalWeight(host.engine, account.id, typed, account.unit)
    if (result.status === 'saved') {
      setError(null)
      announcer.success(typed.trim() === '' ? 'Goal weight cleared' : 'Goal weight saved')
      return
    }
    const message =
      result.status === 'refused' ? result.reason : 'Not saved. Your phone could not store it.'
    setError(message)
    announcer.failure(message)
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Body weight goal
      </Text>
      <TextField
        label={`Goal weight in ${account.unit}`}
        value={typed}
        onChangeText={setTyped}
        onEndEditing={save}
        keyboardType="decimal-pad"
        returnKeyType="done"
        placeholder="None"
        error={error}
      />
      <Text variant="caption" tone="secondary">
        Shown as a dashed line on the Progress body-weight chart. Leave blank for no goal.
      </Text>
    </Card>
  )
}

const styles = StyleSheet.create({
  units: { gap: spacing.xs },
})
