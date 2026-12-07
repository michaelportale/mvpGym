import { useCallback, useEffect, useState } from 'react'
import { AppState, Linking } from 'react-native'
import { useAnnouncer } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { Button, Card, confirm, ListRow, Text } from '../../ui/index.ts'
import {
  disconnectWhoop,
  onWhoopChange,
  startWhoopConnect,
  type WhoopStatus,
  whoopStatus,
} from './whoop-model.ts'

/** WHOOP cards name WHOOP's own failures (502/503) instead of "can't reach the server". */
const whoopApi = () => appApi({ serverErrors: true })

/** Settings → WHOOP: connect in the browser, the status, and disconnect. */
export function WhoopCard() {
  const announcer = useAnnouncer()
  const [status, setStatus] = useState<WhoopStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setStatus(await whoopStatus(whoopApi()))
  }, [])

  // Connecting finishes in the browser and then the app, so look again whenever the app comes
  // back and when the completion link lands.
  useEffect(() => {
    void refresh()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh()
    })
    const off = onWhoopChange(() => void refresh())
    return () => {
      sub.remove()
      off()
    }
  }, [refresh])

  async function connect() {
    setBusy(true)
    try {
      const outcome = await startWhoopConnect(whoopApi(), (url) => Linking.openURL(url))
      if (outcome.kind === 'failed') announcer.failure(outcome.message)
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    const ok = await confirm({
      title: 'Disconnect WHOOP?',
      message: 'mvpGym stops reading WHOOP and forgets its access. Your data stays in WHOOP.',
      confirmLabel: 'Disconnect',
      destructive: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const outcome = await disconnectWhoop(whoopApi())
      if (outcome.kind === 'done') announcer.success('WHOOP disconnected')
      else announcer.failure(outcome.message)
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const value =
    status === null
      ? 'Checking…'
      : status.kind === 'failed'
        ? 'Unknown'
        : !status.configured
          ? 'Not set up'
          : status.connected
            ? 'Connected'
            : 'Not connected'

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        WHOOP
      </Text>
      <ListRow title="WHOOP" value={value} />
      {status?.kind === 'failed' && <Text tone="secondary">{status.message}</Text>}
      {status?.kind === 'ok' && !status.configured && (
        <Text tone="secondary">WHOOP is not set up on your server.</Text>
      )}
      {status?.kind === 'ok' && status.configured && !status.connected && (
        <>
          <Text tone="secondary">
            Shows recovery, sleep and strain on Today. Agents never see WHOOP data.
          </Text>
          <Button title="Connect WHOOP" disabled={busy} onPress={() => void connect()} />
        </>
      )}
      {status?.kind === 'ok' && status.connected && (
        <Button
          variant="destructive"
          title="Disconnect WHOOP"
          disabled={busy}
          onPress={() => void disconnect()}
        />
      )}
    </Card>
  )
}
