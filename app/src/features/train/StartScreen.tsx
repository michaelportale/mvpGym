import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { chooseGym, gymChoices } from '../plan/gyms-model.ts'
import { deviceNow } from './clock.ts'
import { nextUp, routinesOf, type StartOutcome } from './session-model.ts'
import { useStartSession } from './use-train.ts'

export function StartScreen() {
  const view = useView()
  const host = useHost()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const start = useStartSession()
  const gyms = gymChoices(view)
  const [error, setError] = useState<string | null>(null)
  const routines = routinesOf(view)
  const next = nextUp(view, deviceNow())
  const nextName = next && routines.find((r) => r.id === next.routineId)?.name

  function show(outcome: StartOutcome) {
    setError(outcome.status === 'started' ? null : outcome.message)
  }

  function pickGym(gym: { id: string; name: string }) {
    if (chooseGym(host.engine, gym.id).status === 'saved') {
      setError(null)
      announcer.success(`Training at ${gym.name}`)
    } else {
      haptics.play('write-failed')
      setError('Could not change the gym on this phone. Try again.')
    }
  }

  return (
    <Screen title="Train" sync squawk="Train">
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {gyms.length > 1 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Gym
          </Text>
          {!gyms.some((gym) => gym.current) && (
            <Text variant="secondary" tone="secondary">
              Pick where you are training, so sessions use that gym's stations.
            </Text>
          )}
          {gyms.map((gym) => (
            <ListRow
              key={gym.id}
              title={gym.name}
              selected={gym.current}
              onPress={() => pickGym(gym)}
            />
          ))}
        </Card>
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
            onPress={() => show(start.fromRoutine(next.routineId))}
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
              onPress={() => show(start.fromRoutine(routine.id))}
            />
          ))}
        </Card>
      )}
      <Button
        variant="secondary"
        title="Start an empty session"
        onPress={() => show(start.empty())}
      />
    </Screen>
  )
}
