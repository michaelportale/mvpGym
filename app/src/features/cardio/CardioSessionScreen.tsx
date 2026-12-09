import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import { cardioOf, deleteCardio, saveEffort, sessionLines } from './cardio-model.ts'

export const EFFORTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const

/** One cardio session: what is known about it, an effort rating, and delete. */
export function CardioSessionScreen({ sessionId }: { sessionId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const [message, setMessage] = useState<string | null>(null)
  const session = cardioOf(view).find(({ id }) => id === sessionId)

  if (session === undefined)
    return (
      <Screen title="Cardio session">
        <Empty
          title="This session was deleted"
          message="It may have been removed on another device."
        />
      </Screen>
    )

  function fail(text: string) {
    haptics.play('write-failed')
    setMessage(text)
    announcer.failure(text)
  }

  function rate(rpe: number) {
    // Tapping the chosen rating again clears it.
    const next = session?.rpe === rpe ? null : rpe
    if (saveEffort(host.engine, sessionId, next).status !== 'saved')
      return fail('Could not save on this phone. Try again.')
    setMessage(null)
    announcer.success(next === null ? 'Effort cleared' : `Effort ${next} of 10`)
  }

  async function remove() {
    const ok = await confirm({
      title: 'Delete this session?',
      message:
        session?.source === 'health'
          ? 'It stays in Apple Health and is not imported again.'
          : 'This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (deleteCardio(host.engine, sessionId).status !== 'saved')
      return fail('Could not delete it on this phone. Try again.')
    announcer.success('Session deleted')
    nav.pop()
  }

  return (
    <Screen title="Cardio session">
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        {sessionLines(session, accountFrom(view.list('settings'))?.unit ?? 'kg').map((line) => (
          <Text key={line}>{line}</Text>
        ))}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Effort
        </Text>
        <View style={styles.chips}>
          {EFFORTS.map((rpe) => (
            <Chip
              key={rpe}
              label={String(rpe)}
              accessibilityLabel={`Effort ${rpe} of 10`}
              selected={session.rpe === rpe}
              onPress={() => rate(rpe)}
            />
          ))}
        </View>
        <Text variant="caption" tone="secondary">
          How hard the whole session felt: 0 is rest, 10 is the hardest you could go.
        </Text>
      </Card>
      <Button variant="destructive" title="Delete session" onPress={() => void remove()} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
