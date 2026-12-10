import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { movedAnnouncement, moveLabel, moveRefusedAnnouncement } from '../../a11y/labels.ts'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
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
import { GoalsScreen } from '../goals/GoalsScreen.tsx'
import { RunPlanScreen, useRunCtx } from '../running/RunPlanScreen.tsx'
import { runningRows } from '../running/run-plan-model.ts'
import { newRowId, useStartSession } from '../train/use-train.ts'
import { CustomExercisesScreen } from './CustomExercisesScreen.tsx'
import {
  createRoutine,
  exerciseCountText,
  heldPlanEdits,
  moveRoutine,
  planRoutines,
} from './plan-model.ts'
import { RoutineScreen } from './RoutineScreen.tsx'
import { ScheduleScreen } from './ScheduleScreen.tsx'
import { StationsScreen } from './StationsScreen.tsx'
import { scheduleView } from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'

/** The Plan tab: how you train, then your routines in your order, then your library. */
export function PlanScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const start = useStartSession()
  const feedback = useWriteFeedback()
  const [name, setName, latestName] = useLatest('')
  const [nameError, setNameError] = useState<string | null>(null)
  const routines = planRoutines(view)
  const schedule = scheduleView(view, scheduleCtx())
  const held = heldPlanEdits(host.engine)
  const running = runningRows(view, useRunCtx())

  function create() {
    const typed = latestName()
    const result = createRoutine(host.engine, typed, { newId: newRowId })
    if (result.status === 'refused') {
      setNameError('Enter a name for the routine.')
      announcer.failure('Enter a name for the routine.')
      return
    }
    if (feedback.report(result, `${typed.trim()} created`)) {
      setName('')
      setNameError(null)
      if (result.status === 'saved') nav.push(<RoutineScreen routineId={result.id} />)
    }
  }

  function move(id: string, routineName: string, direction: 'up' | 'down') {
    const result = moveRoutine(host.engine, id, direction === 'up' ? -1 : 1)
    if (result.status === 'unchanged')
      announcer.say(moveRefusedAnnouncement(routineName, direction))
    else if (result.status === 'saved' && 'position' in result)
      announcer.say(movedAnnouncement(routineName, result.position + 1))
    else feedback.report(result)
  }

  function startRoutine(id: string) {
    const outcome = start.fromRoutine(id)
    feedback.show(outcome.status === 'started' ? null : outcome.message)
  }

  async function discard(id: string) {
    const ok = await confirm({
      title: 'Discard this change?',
      message: 'The server refused it. Discarding removes it from this phone.',
      confirmLabel: 'Discard',
      destructive: true,
    })
    if (ok) host.engine.discard(id)
  }

  return (
    <Screen title="Plan" sync>
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      {held.map((edit) => (
        <Card key={edit.id}>
          <Text tone="danger">{edit.text}</Text>
          <Button variant="destructive" title="Discard" onPress={() => void discard(edit.id)} />
        </Card>
      ))}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          How you train
        </Text>
        <ListRow
          title={schedule === null ? 'Loading your plan' : schedule.summary}
          detail={schedule === null ? 'It arrives with the first sync.' : undefined}
          accessibilityHint="Opens the schedule"
          onPress={() => nav.push(<ScheduleScreen />)}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Running
        </Text>
        {running.length === 0 && (
          <ListRow
            title="Plan your running"
            detail="Add a running base or an event goal first"
            onPress={() => nav.push(<GoalsScreen />)}
          />
        )}
        {running.map((row) => (
          <ListRow
            key={row.goalId}
            title={row.title}
            detail={row.detail}
            accessibilityHint="Opens the running plan"
            onPress={() => nav.push(<RunPlanScreen goalId={row.goalId} />)}
          />
        ))}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Routines
        </Text>
        {routines.length === 0 && (
          <Empty title="No routines yet" message="Name your first routine below." />
        )}
        {routines.map((routine, index) => (
          <View key={routine.id} style={styles.routine}>
            <ListRow
              title={routine.name}
              detail={exerciseCountText(routine.items.length)}
              accessibilityHint="Opens the routine to edit it"
              onPress={() => nav.push(<RoutineScreen routineId={routine.id} />)}
            />
            <View style={styles.actions}>
              <Button
                variant="secondary"
                title="Start"
                accessibilityLabel={`Start ${routine.name}`}
                onPress={() => startRoutine(routine.id)}
              />
              <Button
                variant="secondary"
                title="Up"
                accessibilityLabel={moveLabel(routine.name, 'up')}
                disabled={index === 0}
                onPress={() => move(routine.id, routine.name, 'up')}
              />
              <Button
                variant="secondary"
                title="Down"
                accessibilityLabel={moveLabel(routine.name, 'down')}
                disabled={index === routines.length - 1}
                onPress={() => move(routine.id, routine.name, 'down')}
              />
            </View>
          </View>
        ))}
        <TextField
          label="New routine name"
          value={name}
          error={nameError}
          onChangeText={(text) => {
            setName(text)
            setNameError(null)
          }}
          returnKeyType="done"
          onSubmitEditing={create}
        />
        {nameError !== null && <Text tone="danger">{nameError}</Text>}
        <Button variant="secondary" title="Create routine" onPress={create} />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Library
        </Text>
        <ListRow
          title="Your exercises"
          accessibilityHint="Create and edit your own exercises"
          onPress={() => nav.push(<CustomExercisesScreen />)}
        />
        <ListRow
          title="Stations"
          accessibilityHint="Your gym's machines and stations"
          onPress={() => nav.push(<StationsScreen />)}
        />
      </Card>
    </Screen>
  )
}

const styles = StyleSheet.create({
  routine: { gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
