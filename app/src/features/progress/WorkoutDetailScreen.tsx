import { useView } from '../../app-context.tsx'
import { Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { useUnit } from '../train/use-train.ts'
import { workoutDetail } from './progress-model.ts'

/** One past workout, read-only: when, how much, PRs, and each exercise's sets. */
export function WorkoutDetailScreen({ workoutId }: { workoutId: string }) {
  const view = useView()
  const unit = useUnit()
  const detail = workoutDetail(view, workoutId, unit)
  if (detail === null)
    return (
      <Screen title="Workout">
        <Empty title="This workout was deleted." />
      </Screen>
    )
  return (
    <Screen title={detail.title}>
      <Card>
        <ListRow title={detail.date} detail={detail.detail} />
        {detail.note !== null && <Text tone="secondary">{detail.note}</Text>}
      </Card>
      {detail.prList.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            PRs
          </Text>
          {detail.prList.map((pr) => (
            <Text key={pr}>{pr}</Text>
          ))}
        </Card>
      )}
      {detail.exercises.map((exercise) => (
        <Card key={exercise.exerciseId}>
          <Text variant="headline" accessibilityRole="header">
            {exercise.name}
          </Text>
          {exercise.sets.map((set, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: sets are listed in logged order
            <Text key={i} variant="number">
              {set}
            </Text>
          ))}
        </Card>
      ))}
    </Screen>
  )
}
