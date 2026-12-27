import { useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, confirm, ListRow, Screen, Text } from '../../ui/index.ts'
import { GoalsScreen } from '../goals/GoalsScreen.tsx'
import { RunPlanScreen, useRunCtx } from '../running/RunPlanScreen.tsx'
import { runningRows } from '../running/run-plan-model.ts'
import { CustomExercisesScreen } from './CustomExercisesScreen.tsx'
import { ModeCard } from './ModeCard.tsx'
import { heldPlanEdits } from './plan-model.ts'
import { RoutinesCard } from './RoutinesCard.tsx'
import { ScheduleScreen } from './ScheduleScreen.tsx'
import { StationsScreen } from './StationsScreen.tsx'
import { scheduleView } from './schedule-model.ts'
import { scheduleCtx } from './use-plan.ts'
import { WeekCard } from './WeekCard.tsx'

/** The Plan tab: your schedule, then your routines, running and library. */
export function PlanScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const held = heldPlanEdits(host.engine)
  const running = runningRows(view, useRunCtx())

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
      {held.map((edit) => (
        <Card key={edit.id}>
          <Text tone="danger">{edit.text}</Text>
          <Button variant="destructive" title="Discard" onPress={() => void discard(edit.id)} />
        </Card>
      ))}
      <ModeCard>{(mode) => (mode === 'week' ? <WeekCard /> : <RotationRow />)}</ModeCard>
      <RoutinesCard />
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

/** The rotation is still set on its own screen. */
function RotationRow() {
  const view = useView()
  const nav = useNav()
  return (
    <ListRow
      title={scheduleView(view, scheduleCtx())?.summary ?? 'Rotation'}
      accessibilityHint="Opens the schedule"
      onPress={() => nav.push(<ScheduleScreen />)}
    />
  )
}
