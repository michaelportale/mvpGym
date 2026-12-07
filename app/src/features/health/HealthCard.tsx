import { useCallback, useEffect, useState } from 'react'
import { Alert } from 'react-native'
import { useAnnouncer, useHost, useViewVersion } from '../../app-context.tsx'
import { appHealth } from '../../platform.ts'
import { Button, Card, ListRow, Text } from '../../ui/index.ts'
import {
  enableOutcome,
  HEALTH_UNAVAILABLE,
  type HealthStatus,
  statusLines,
} from './health-status.ts'

/** Settings → Apple Health (B2): the switch, what was sent, and Retry. */
export function HealthCard() {
  const host = useHost()
  const health = appHealth(host)
  const announcer = useAnnouncer()
  const version = useViewVersion()
  const [status, setStatus] = useState<HealthStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    if (health !== null) setStatus(await health.status())
  }, [health])

  // A view change can change what waits; a pass ending changes counts and errors.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the change signal
  useEffect(() => {
    void refresh()
  }, [refresh, version])
  useEffect(() => health?.subscribe(() => void refresh()), [health, refresh])

  if (health === null)
    return (
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Apple Health
        </Text>
        <ListRow title="Apple Health" value="Unavailable" />
        <Text tone="secondary">{HEALTH_UNAVAILABLE}</Text>
      </Card>
    )

  async function act(work: () => Promise<void>) {
    setBusy(true)
    try {
      await work()
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  async function toggle() {
    if (health === null || status === null || busy) return
    if (!status.on) {
      // Asked here, in Settings, never on a workout screen.
      await act(() => health.enable())
      const outcome = enableOutcome(await health.status())
      if (outcome.ok) announcer.success(outcome.message)
      else announcer.failure(outcome.message)
      return
    }
    const remove = await askTurnOff()
    if (remove === null) return
    await act(() => health.disable({ remove }))
    announcer.say('Apple Health off')
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Apple Health
      </Text>
      <ListRow
        title="Sync with Apple Health"
        selected={status?.on ?? false}
        onPress={() => void toggle()}
        accessibilityHint="Saves finished workouts and typed weigh-ins, and reads body weight from other apps"
      />
      {status !== null &&
        statusLines(status).map((line) => (
          <Text key={line} tone="secondary">
            {line}
          </Text>
        ))}
      {status?.on === true && (
        <Button
          variant="secondary"
          title="Retry now"
          disabled={busy}
          onPress={() => void act(() => health.run())}
        />
      )}
    </Card>
  )
}

/** Off keeps what is in Health; off-and-remove deletes it. null: cancelled. */
function askTurnOff(): Promise<boolean | null> {
  return new Promise((resolve) => {
    Alert.alert(
      'Turn off Apple Health?',
      'mvpGym stops sending and reading at once. Your training in mvpGym is kept either way.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: 'Turn off', onPress: () => resolve(false) },
        {
          text: 'Also remove everything mvpGym wrote to Health',
          style: 'destructive',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    )
  })
}
