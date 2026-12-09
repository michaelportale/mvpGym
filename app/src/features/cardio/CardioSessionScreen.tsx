import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import { EFFORT_SCALE, EffortChips } from '../load/EffortChips.tsx'
import { accountFrom } from '../settings/account.ts'
import { cardioOf, deleteCardio, saveEffort, sessionLines } from './cardio-model.ts'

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

  function rate(next: number | null) {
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
        <EffortChips value={session.rpe} onChange={rate} />
        <Text variant="caption" tone="secondary">
          {EFFORT_SCALE}
        </Text>
      </Card>
      <Button variant="destructive" title="Delete session" onPress={() => void remove()} />
    </Screen>
  )
}
