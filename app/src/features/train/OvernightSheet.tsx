import { defaultFinishEnd, sessionOffsetMinutes, type Workout } from '@gym-next/core'
import { StyleSheet, View } from 'react-native'
import { spacing } from '../../theme/tokens.ts'
import { Button, Sheet, Text } from '../../ui/index.ts'
import { deviceNow } from './clock.ts'
import { wallTime } from './format.ts'
import { sessionActivityMs } from './session-model.ts'
import type { SessionStore } from './session-store.ts'

/**
 * S2 / D2: the session sat idle across midnight, so nothing was logged. Resume, Finish (saying
 * which end it uses, with now as the other choice) or Discard.
 */
export function OvernightSheet({
  visible,
  workout,
  store,
  onResume,
  onFinish,
  onDiscard,
  onClose,
}: {
  visible: boolean
  workout: Workout
  store: SessionStore
  onResume: () => void
  onFinish: (end: string) => void
  onDiscard: () => void
  onClose: () => void
}) {
  if (!visible) return null
  const offset = sessionOffsetMinutes(workout.startedAt)
  const idleSince = wallTime(new Date(sessionActivityMs(workout, { store })).toISOString(), offset)
  const end = defaultFinishEnd(workout)
  const now = deviceNow()
  const anyDone = workout.sets.some((set) => set.completedAt !== null)
  return (
    <Sheet visible title="Still training?" onClose={onClose}>
      <View style={styles.body}>
        <Text>
          This session has been idle since {idleSince}, before midnight. Nothing was logged.
        </Text>
        <Button title="Resume session" onPress={onResume} />
        <Button
          variant="secondary"
          title={`Finish, ending at ${wallTime(end, offset)}`}
          accessibilityHint={anyDone ? 'Ends at your last set' : 'Ends when the session started'}
          onPress={() => onFinish(end)}
        />
        <Button
          variant="secondary"
          title={`Finish, ending now (${wallTime(now, offset)})`}
          onPress={() => onFinish(now)}
        />
        <Button variant="destructive" title="Discard session" onPress={onDiscard} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
})
