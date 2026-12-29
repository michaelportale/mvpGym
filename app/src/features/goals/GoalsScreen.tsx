import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, ListRow, Screen, Text } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { GoalScreen } from './GoalScreen.tsx'
import {
  addableKinds,
  applyTargets,
  copiedTargetNote,
  goalLines,
  needsBodyGoal,
  targetLines,
  targetsAt,
} from './goals-model.ts'
import { ProfileScreen } from './ProfileScreen.tsx'

/** Your goals, the daily targets the body goal gives, and the answers they are worked out from. */
export function GoalsScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const { nowIso, today } = useHomeCtx()
  const [message, setMessage] = useState<string | null>(null)
  const goals = goalLines(view, today)
  const read = targetsAt(view, nowIso)
  const copied = copiedTargetNote(view, read)
  const shown = targetLines(read, accountFrom(view.list('settings'))?.unit ?? 'kg')

  function copyTargets() {
    const result = applyTargets(host.engine, read)
    if (result.status === 'saved') {
      setMessage(null)
      announcer.success('Daily nutrition targets updated')
      return
    }
    haptics.play('write-failed')
    const text = 'Could not save the targets on this phone. Try again.'
    setMessage(text)
    announcer.failure(text)
  }

  return (
    <Screen title="Goals">
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      {addableKinds(view, today).length > 0 && (
        <Button title="Add goal" onPress={() => nav.push(<GoalScreen goalId={null} />)} />
      )}
      {(goals.length > 0 || needsBodyGoal(view)) && (
        <Card>
          {needsBodyGoal(view) && (
            <ListRow
              title="Maintain (default)"
              detail="No body goal chosen, so the target is to hold weight. Tap to choose."
              onPress={() => nav.push(<GoalScreen goalId={null} />)}
            />
          )}
          {goals.map((goal) => (
            <ListRow
              key={goal.id}
              title={goal.primary ? `${goal.title} · Main goal` : goal.title}
              detail={goal.detail}
              onPress={() => nav.push(<GoalScreen goalId={goal.id} />)}
            />
          ))}
        </Card>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Daily targets
        </Text>
        {shown.headline !== null && <Text>{shown.headline}</Text>}
        {shown.lines.map((line) => (
          <Text key={line} variant="secondary">
            {line}
          </Text>
        ))}
        {shown.notes.map((note) => (
          <Text key={note} variant="caption" tone="secondary">
            {note}
          </Text>
        ))}
        {copied !== null && <Text variant="secondary">{copied}</Text>}
        {shown.headline !== null && (
          <Button
            variant="secondary"
            title="Use as my nutrition targets"
            accessibilityHint="Sets your daily calorie and protein targets to these"
            onPress={copyTargets}
          />
        )}
      </Card>
      <Card>
        <ListRow
          title="About you"
          detail="Sex, birth year, height and running history, used for the estimates"
          onPress={() => nav.push(<ProfileScreen />)}
        />
      </Card>
    </Screen>
  )
}
