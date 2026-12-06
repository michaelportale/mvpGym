import { useState } from 'react'
import { useAnnouncer, useView } from '../../app-context.tsx'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { deviceNow } from './clock.ts'
import { nextUp, routinesOf } from './session-model.ts'
import { useStartSession } from './use-train.ts'

export function StartScreen() {
  const view = useView()
  const announcer = useAnnouncer()
  const start = useStartSession()
  const [error, setError] = useState<string | null>(null)
  const routines = routinesOf(view)
  const next = nextUp(view, deviceNow())
  const nextName = next && routines.find((r) => r.id === next.routineId)?.name

  function run(action: () => void) {
    try {
      action()
      setError(null)
    } catch {
      const message = 'Could not start the session. Try again.'
      setError(message)
      announcer.failure(message)
    }
  }

  return (
    <Screen title="Train" sync squawk="Train">
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {next !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            {next.title}
          </Text>
          {next.detail !== '' && (
            <Text variant="secondary" tone="secondary">
              {next.detail}
            </Text>
          )}
          <Button
            title={`Start ${nextName ?? 'session'}`}
            onPress={() => run(() => start.fromRoutine(next.routineId))}
          />
        </Card>
      )}
      {routines.length === 0 ? (
        <Empty
          title="No routines yet"
          message="Start an empty session and add exercises as you go."
        />
      ) : (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Routines
          </Text>
          {routines.map((routine) => (
            <ListRow
              key={routine.id}
              title={routine.name}
              detail={`${routine.items.length} ${routine.items.length === 1 ? 'exercise' : 'exercises'}`}
              accessibilityHint="Starts this session"
              onPress={() => run(() => start.fromRoutine(routine.id))}
            />
          ))}
        </Card>
      )}
      <Button
        variant="secondary"
        title="Start an empty session"
        onPress={() => run(() => start.empty())}
      />
    </Screen>
  )
}
