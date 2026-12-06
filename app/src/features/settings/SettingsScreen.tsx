import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { parseServerUrl } from '../../config.ts'
import { useNav } from '../../nav/nav-context.ts'
import { appDevicePrefs, appServerUrl, buildServerUrl } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Text, TextField } from '../../ui/index.ts'
import { AgentAccessScreen } from '../agents/AgentAccessScreen.tsx'
import { AgentChangesScreen } from '../agents/AgentChangesScreen.tsx'
import { DiagnosticsScreen } from '../diagnostics/DiagnosticsScreen.tsx'
import { HEALTH_UNAVAILABLE } from '../health/health-status.ts'
import { ImportScreen } from '../import/ImportScreen.tsx'
import { RemindersCard } from '../reminders/RemindersCard.tsx'
import { SessionsScreen } from '../sessions/SessionsScreen.tsx'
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
  const nav = useNav()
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
      <RemindersCard />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Agents
        </Text>
        <ListRow
          title="Agent access"
          detail="Tokens for an agent such as an MCP coach"
          onPress={() => nav.push(<AgentAccessScreen />)}
        />
        <ListRow
          title="Agent changes"
          detail="Review and undo what agents changed"
          onPress={() => nav.push(<AgentChangesScreen />)}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Data
        </Text>
        <ListRow
          title="Import workouts"
          detail="From a Strong, Hevy, FitNotes or Gravl CSV"
          onPress={() => nav.push(<ImportScreen />)}
        />
        <ListRow
          title="Diagnostics"
          detail="Sync, held changes, export, storage check, squawks"
          onPress={() => nav.push(<DiagnosticsScreen />)}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Apple Health
        </Text>
        <ListRow title="Apple Health" value="Unavailable" />
        <Text tone="secondary">{HEALTH_UNAVAILABLE}</Text>
      </Card>
      <ServerCard />
      <ListRow
        title="Sessions and devices"
        detail="Where you are signed in"
        onPress={() => nav.push(<SessionsScreen />)}
      />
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

/** D23: the server address is editable (for the move to the Mac mini); it applies on next launch. */
function ServerCard() {
  const announcer = useAnnouncer()
  const prefs = appDevicePrefs()
  const [saved, setSaved] = useState(() => prefs.get('serverUrl'))
  const [typed, setTyped] = useState(saved ?? appServerUrl())
  const [error, setError] = useState<string | null>(null)
  const inUse = appServerUrl()
  const next = saved ?? buildServerUrl()

  function save() {
    const parsed = parseServerUrl(typed)
    if (!parsed.ok) {
      setError(parsed.reason)
      announcer.failure(parsed.reason)
      return
    }
    setError(null)
    setTyped(parsed.url)
    if (parsed.url === next) return
    try {
      if (parsed.url === buildServerUrl()) prefs.remove('serverUrl')
      else prefs.set('serverUrl', parsed.url)
      setSaved(parsed.url === buildServerUrl() ? null : parsed.url)
      announcer.success('Server address saved. It is used the next time you open the app.')
    } catch {
      setError('Not saved. This phone could not store it.')
    }
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Server
      </Text>
      <TextField
        label="Server address"
        value={typed}
        onChangeText={setTyped}
        onEndEditing={save}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        error={error}
      />
      <Text variant="caption" tone="secondary">
        {next === inUse
          ? `In use: ${inUse}`
          : `In use until you next open the app: ${inUse}. Then: ${next}.`}
      </Text>
      {saved !== null && (
        <Button
          variant="secondary"
          title="Use the built-in address"
          onPress={() => {
            prefs.remove('serverUrl')
            setSaved(null)
            setTyped(buildServerUrl())
            setError(null)
          }}
        />
      )}
    </Card>
  )
}

const styles = StyleSheet.create({
  units: { gap: spacing.xs },
})
