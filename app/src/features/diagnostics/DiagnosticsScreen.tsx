import { useCallback, useEffect, useReducer, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useNow, useView } from '../../app-context.tsx'
import { shareTextFile } from '../../native/share.ts'
import {
  appExport,
  appServerUrl,
  appSqlDb,
  appStorageCheck,
  appVersion,
  checkAppServer,
} from '../../platform.ts'
import { clearSquawks, exportSquawks, listSquawks } from '../../squawk/squawk.ts'
import { failureText } from '../../sync/failure-text.ts'
import { useSyncStatus } from '../../sync/use-sync-status.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Button, Card, confirm, ListRow, Screen, Text } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import type { ServerCheck } from './diagnostics-model.ts'
import {
  discardHeld,
  retryHeld,
  statusHeadline,
  storageWarning,
  updateNotice,
} from './diagnostics-model.ts'
import type { StorageCheck } from './storage-check.ts'

/** F1–F3: sync detail, held writes, server and storage checks, export and the squawk log. */
export function DiagnosticsScreen() {
  const host = useHost()
  const view = useView()
  const status = useSyncStatus(host)
  const now = useNow(30_000)
  const account = accountFrom(view.list('settings'))
  const [syncing, setSyncing] = useState(false)
  const offset = deviceOffset(now)
  const warning = storageWarning(status)
  const notice = updateNotice(status)

  return (
    <Screen title="Diagnostics">
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Sync
        </Text>
        <Text accessibilityLiveRegion="polite">{statusHeadline(status, now)}</Text>
        {warning !== null && (
          <Text tone="danger" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {warning}
          </Text>
        )}
        {notice !== null && (
          <Text tone={status.update === 'required' ? 'danger' : 'secondary'}>{notice}</Text>
        )}
        <ListRow title="Waiting to send" value={String(status.queued)} />
        <ListRow title="Sent, not yet confirmed" value={String(status.acked)} />
        <ListRow title="Held back" value={String(status.quarantined.length)} />
        <ListRow title="Paused by a safety check" value={String(status.blocked)} />
        <ListRow
          title="Last synced"
          value={
            status.lastSyncedAt === null
              ? 'Not this session'
              : whenText(status.lastSyncedAt, offset)
          }
        />
        <ListRow title="Server history" detail={status.historyId ?? 'None yet'} />
        <Button
          title={syncing ? 'Syncing…' : 'Sync now'}
          disabled={syncing || status.state === 'signed_out' || status.state === 'unbound'}
          onPress={async () => {
            setSyncing(true)
            try {
              await host.syncNow()
            } finally {
              setSyncing(false)
            }
          }}
        />
      </Card>
      {status.historyResetAt !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            The server restarted
          </Text>
          <Text>
            The server restarted or was restored from a backup, so this phone loaded a fresh copy.
            Changes that were still waiting on this phone were kept and sent again.
          </Text>
          <Button variant="secondary" title="Got it" onPress={host.acknowledgeHistoryReset} />
        </Card>
      )}
      <HeldCard />
      <ServerCard signedInAs={account?.displayName ?? null} />
      <StorageCard />
      <ExportCard />
      <SquawksCard />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          This app
        </Text>
        <ListRow title="Version" value={appVersion()} />
      </Card>
    </Screen>
  )
}

function HeldCard() {
  const host = useHost()
  const view = useView()
  const status = useSyncStatus(host)
  const announcer = useAnnouncer()
  if (status.quarantined.length === 0) return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Held back
      </Text>
      <Text tone="secondary">
        The server refused these. Retry sends one again; Discard removes it from this phone.
      </Text>
      {status.quarantined.map((m) => {
        const text = failureText(m, view)
        return (
          <View key={m.id} style={styles.held}>
            <Text>{text}</Text>
            <View style={styles.row}>
              <Button
                variant="secondary"
                title="Retry"
                accessibilityHint="Sends this change again at the next sync"
                onPress={() => {
                  retryHeld(host.engine, m.id)
                  announcer.say('Queued again')
                }}
              />
              <Button
                variant="destructive"
                title="Discard"
                onPress={async () => {
                  const confirmed = await confirm({
                    title: 'Discard this change?',
                    message: `${text} Discarding removes it from this phone for good.`,
                    confirmLabel: 'Discard',
                    destructive: true,
                  })
                  if (discardHeld(host.engine, m.id, { confirmed }) === 'discarded')
                    announcer.say('Discarded')
                }}
              />
            </View>
          </View>
        )
      })}
    </Card>
  )
}

function serverWords(check: ServerCheck | null): string {
  if (check === null) return 'Checking…'
  if (check.kind === 'unreachable') return 'Not reachable right now (the Mac may be asleep)'
  if (check.kind === 'unhealthy') return 'Reachable, but its database is not answering'
  return `Reachable · version ${check.version ?? 'unknown'} · ${check.latencyMs} ms`
}

function ServerCard({ signedInAs }: { signedInAs: string | null }) {
  const [check, setCheck] = useState<ServerCheck | null>(null)
  const run = useCallback(() => {
    setCheck(null)
    void checkAppServer().then(setCheck)
  }, [])
  useEffect(run, [run])
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Server
      </Text>
      <ListRow title="Address" detail={appServerUrl()} />
      <ListRow title="Status" detail={serverWords(check)} />
      <ListRow title="Signed in as" value={signedInAs ?? 'Not known yet'} />
      <Button variant="secondary" title="Check again" onPress={run} />
    </Card>
  )
}

function StorageCard() {
  const [result, setResult] = useState<StorageCheck | null>(null)
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Storage check
      </Text>
      <Text tone="secondary">Saves, reads and deletes a test row on this phone.</Text>
      {result !== null && (
        <Text tone={result.ok ? 'primary' : 'danger'} accessibilityLiveRegion="polite">
          {result.ok ? 'Passed: this phone can save your training.' : `Failed: ${result.message}`}
        </Text>
      )}
      <Button
        variant="secondary"
        title={result === null ? 'Run storage check' : 'Run again'}
        onPress={() => setResult(appStorageCheck())}
      />
    </Card>
  )
}

/** F2: finished workouts and the pending queue as JSON through the share sheet. */
export function ExportCard() {
  const [message, setMessage] = useState<string | null>(null)
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Export
      </Text>
      <Text tone="secondary">
        Every finished workout and every change still waiting to sync, as one file. No password or
        sign-in token is included. Progress photos stay on this phone.
      </Text>
      {message !== null && <Text accessibilityLiveRegion="polite">{message}</Text>}
      <Button
        variant="secondary"
        title="Export training"
        onPress={() => void exportTraining().then(setMessage)}
      />
    </Card>
  )
}

/** Builds the export from storage and opens the share sheet; resolves with a message, if any. */
export async function exportTraining(): Promise<string | null> {
  try {
    const result = appExport()
    if (result.kind === 'empty') return result.message
    await shareTextFile(result.filename, result.json)
    return null
  } catch {
    return 'Could not create the export file.'
  }
}

function SquawksCard() {
  // The log lives outside React; a clear re-reads it.
  const [, reread] = useReducer((n: number) => n + 1, 0)
  const count = listSquawks(appSqlDb()).length
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Squawks
      </Text>
      <ListRow title="Saved on this phone" value={String(count)} />
      <Button
        variant="secondary"
        title="Export squawks"
        onPress={() =>
          void shareTextFile('mvpgym-squawks.md', exportSquawks(appSqlDb())).catch(() => {})
        }
      />
      <Button
        variant="destructive"
        title="Clear squawks"
        disabled={count === 0}
        onPress={async () => {
          const confirmed = await confirm({
            title: `Clear ${count === 1 ? '1 squawk' : `${count} squawks`}?`,
            message: 'They are only on this phone, so they cannot be brought back.',
            confirmLabel: 'Clear',
            destructive: true,
          })
          if (clearSquawks(appSqlDb(), { confirmed }) === 'cleared') reread()
        }}
      />
    </Card>
  )
}

const styles = StyleSheet.create({
  held: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
})
