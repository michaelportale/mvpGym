import { fromKg, type PrMetric, sessionOffsetMinutes } from '@gym-next/core'
import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { clockText, loadText, wallTime } from './format.ts'
import { finishSummary } from './session-model.ts'
import { useUnit } from './use-train.ts'

const METRIC: Record<PrMetric, string> = {
  e1rm: 'Best estimated max',
  load: 'Heaviest weight',
  reps: 'Most reps',
  volume: 'Best set volume',
}

/** After Finish: what the session added up to. */
export function FinishSummaryScreen({ workoutId }: { workoutId: string }) {
  const view = useView()
  const nav = useNav()
  const unit = useUnit()
  const summary = finishSummary(view, workoutId)
  if (summary === null) {
    return (
      <Screen title="Workout">
        <Empty title="This workout is no longer here" />
      </Screen>
    )
  }
  const offset = sessionOffsetMinutes(summary.startedAt)
  const volume = Math.round(fromKg(summary.volume.kg, unit))
  return (
    <Screen title="Workout done">
      <Card>
        <Text variant="headline" accessibilityRole="header">
          {summary.name ?? 'Session'}
        </Text>
        <ListRow
          title="Time"
          value={`${clockText(summary.durationMs)}${
            summary.endedAt
              ? `, ${wallTime(summary.startedAt, offset)} to ${wallTime(summary.endedAt, offset)}`
              : ''
          }`}
        />
        <ListRow title="Sets done" value={String(summary.setsDone)} />
        <ListRow
          title="Volume"
          value={`${summary.volume.partial ? 'at least ' : ''}${volume} ${unit}`}
        />
      </Card>
      {summary.prs.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Personal records
          </Text>
          {summary.prs.map((pr) => (
            <ListRow
              key={`${pr.setId}-${pr.metric}`}
              title={pr.exerciseName}
              detail={METRIC[pr.metric]}
              value={`${loadText(pr.load, unit)} × ${pr.reps}`}
            />
          ))}
        </Card>
      )}
      <Button title="Done" onPress={nav.pop} />
    </Screen>
  )
}
