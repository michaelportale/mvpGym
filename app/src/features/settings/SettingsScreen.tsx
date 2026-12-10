import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { appServerUrl, buildServerUrl, setAppServerUrl } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  confirm,
  Empty,
  ListRow,
  Screen,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import { AgentAccessScreen } from '../agents/AgentAccessScreen.tsx'
import { AgentChangesScreen } from '../agents/AgentChangesScreen.tsx'
import { ProposalsScreen } from '../coach/ProposalsScreen.tsx'
import { DiagnosticsScreen } from '../diagnostics/DiagnosticsScreen.tsx'
import { checkServer } from '../diagnostics/diagnostics-model.ts'
import { FriendsScreen } from '../friends/FriendsScreen.tsx'
import { HealthCard } from '../health/HealthCard.tsx'
import { ImportScreen } from '../import/ImportScreen.tsx'
import { RemindersCard } from '../reminders/RemindersCard.tsx'
import { SecurityScreen } from '../sessions/SecurityScreen.tsx'
import { SessionsScreen } from '../sessions/SessionsScreen.tsx'
import { TrainPrefsCard } from '../train/TrainPrefsCard.tsx'
import { WhoopCard } from '../whoop/WhoopCard.tsx'
import {
  type Account,
  accountFrom,
  displayNameError,
  goalWeightOf,
  saveGoalWeight,
} from './account.ts'
import { changeServer } from './server-change.ts'
import {
  clearError,
  type DefaultsDraft,
  type DefaultsErrors,
  defaultsDraftOf,
  defaultsPlaceholders,
  saveTrainingDefaults,
} from './training-defaults.ts'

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
          <TrainingDefaultsCard account={account} />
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
        <ListRow
          title="Proposed changes"
          detail="Approve or decline changes drafted for you"
          onPress={() => nav.push(<ProposalsScreen />)}
        />
      </Card>
      <ListRow
        title="Friends"
        detail="Codes, your card and your friends' cards"
        onPress={() => nav.push(<FriendsScreen />)}
      />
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
      <HealthCard />
      <WhoopCard />
      <ServerCard />
      <ListRow
        title="Sessions and devices"
        detail="Where you are signed in"
        onPress={() => nav.push(<SessionsScreen />)}
      />
      <ListRow
        title="Security"
        detail="Your sign-ins, failed sign-ins and agent token use"
        onPress={() => nav.push(<SecurityScreen />)}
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
  const [name, setName, latestName] = useLatest(account.displayName)
  const [error, setError] = useState<string | null>(null)
  // A sync that brings a new name replaces the draft.
  useEffect(() => setName(account.displayName), [account.displayName, setName])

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
    const trimmed = latestName().trim()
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
  const [typed, setTyped, latestTyped] = useLatest(saved)
  const [error, setError] = useState<string | null>(null)
  // A sync (or a unit change) that brings a new goal replaces the draft.
  useEffect(() => setTyped(saved), [saved, setTyped])

  function save() {
    const text = latestTyped()
    if (text.trim() === saved) return
    const result = saveGoalWeight(host.engine, account.id, text, account.unit)
    if (result.status === 'saved') {
      setError(null)
      announcer.success(text.trim() === '' ? 'Goal weight cleared' : 'Goal weight saved')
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

/**
 * D4: rest, burst rest, bar and plate sizes, synced in the settings row. Blank uses the default
 * shown as the placeholder. The session's rest timer and plate line read them.
 */
function TrainingDefaultsCard({ account }: { account: Account }) {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const saved = defaultsDraftOf(view.list('settings'), account.unit)
  const savedKey = JSON.stringify(saved)
  const placeholder = defaultsPlaceholders(account.unit)
  // Save reads the latest draft, so a tap right after fast typing loses nothing.
  const [draft, setDraft, latestDraft] = useLatest<DefaultsDraft>(saved)
  const [errors, setErrors] = useState<DefaultsErrors>({})
  const [failed, setFailed] = useState<string | null>(null)
  // A sync (or a unit change) that brings new defaults replaces the draft.
  useEffect(() => setDraft(JSON.parse(savedKey) as DefaultsDraft), [savedKey, setDraft])

  const field = (key: keyof DefaultsDraft) => (text: string) => {
    setDraft((previous) => ({ ...previous, [key]: text }))
    setErrors((previous) => clearError(previous, key))
  }

  function save() {
    const result = saveTrainingDefaults(host.engine, account.id, latestDraft(), saved, account.unit)
    if (result.status === 'refused') {
      setErrors(result.errors)
      setFailed(null)
      announcer.failure(Object.values(result.errors)[0] ?? 'Check the training defaults.')
      return
    }
    setErrors({})
    if (result.status === 'failed') {
      setFailed('Not saved. Your phone could not store it.')
      announcer.failure('Not saved. Your phone could not store it.')
      return
    }
    setFailed(null)
    announcer.success(
      result.status === 'saved' ? 'Training defaults saved' : 'Training defaults unchanged',
    )
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Training defaults
      </Text>
      <TextField
        label="Rest between sets, seconds"
        value={draft.rest}
        onChangeText={field('rest')}
        keyboardType="number-pad"
        placeholder={placeholder.rest}
        error={errors.rest}
      />
      <TextField
        label="Rest between rest-pause bursts, seconds"
        value={draft.burstRest}
        onChangeText={field('burstRest')}
        keyboardType="number-pad"
        placeholder={placeholder.burstRest}
        error={errors.burstRest}
      />
      <TextField
        label={`Bar weight in ${account.unit}`}
        value={draft.bar}
        onChangeText={field('bar')}
        keyboardType="decimal-pad"
        placeholder={placeholder.bar}
        error={errors.bar}
      />
      <TextField
        label={`Plate sizes in ${account.unit}, separated by commas`}
        value={draft.plates}
        onChangeText={field('plates')}
        keyboardType="numbers-and-punctuation"
        autoCorrect={false}
        placeholder={placeholder.plates}
        error={errors.plates}
      />
      <Text variant="caption" tone="secondary">
        Leave a field blank for the default shown. The plate line under a barbell weight uses your
        bar and plates; a routine's own rest still wins over the default.
      </Text>
      {failed !== null && (
        <Text variant="caption" tone="danger">
          {failed}
        </Text>
      )}
      <Button variant="secondary" title="Save training defaults" onPress={save} />
    </Card>
  )
}

/**
 * D23 / F15: the server address is editable (for the move to the Mac mini). The new address must
 * answer /health; changing it signs out first, so the old session token never reaches it.
 */
function ServerCard() {
  const host = useHost()
  const announcer = useAnnouncer()
  const [typed, setTyped, latestTyped] = useLatest(appServerUrl)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inUse = appServerUrl()

  async function change(url: string) {
    setBusy(true)
    const result = await changeServer({
      typed: url,
      current: appServerUrl(),
      pending: host.status().pending,
      check: (next) =>
        checkServer({ baseUrl: next, fetch: (u, init) => fetch(u, init), now: () => Date.now() }),
      confirmPending: () =>
        confirm({
          title: 'Change server with changes waiting?',
          message:
            'Some changes on this phone have not reached the server yet. They stay here and sync once you sign in to the new server as the same account. Export them first from Diagnostics if you want a copy.',
          confirmLabel: 'Change server',
          destructive: true,
        }),
      signOut: host.signOut,
      apply: setAppServerUrl,
    }).catch(() => ({ kind: 'refused' as const, reason: 'Could not check that address.' }))
    setBusy(false)
    if (result.kind === 'refused') {
      setError(result.reason)
      announcer.failure(result.reason)
      return
    }
    setError(null)
    if (result.kind === 'changed') {
      setTyped(result.url)
      announcer.success('Server changed. Sign in to the new server.')
    } else setTyped(appServerUrl())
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
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        onSubmitEditing={() => void change(latestTyped())}
        error={error}
      />
      <Text variant="caption" tone="secondary">
        {`In use: ${inUse}. Changing it checks the new server and signs you out; your training stays on this phone.`}
      </Text>
      <Button
        variant="secondary"
        title={busy ? 'Checking…' : 'Change server'}
        disabled={busy || typed.trim() === inUse}
        onPress={() => void change(latestTyped())}
      />
      {inUse !== buildServerUrl() && (
        <Button
          variant="secondary"
          title="Use the built-in address"
          disabled={busy}
          onPress={() => void change(buildServerUrl())}
        />
      )}
    </Card>
  )
}

const styles = StyleSheet.create({
  units: { gap: spacing.xs },
})
