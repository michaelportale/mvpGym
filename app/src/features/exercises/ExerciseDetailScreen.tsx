import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { LineChart } from '../charts/LineChart.tsx'
import { CustomExerciseScreen } from '../plan/CustomExerciseScreen.tsx'
import { useUnit } from '../train/use-train.ts'
import { ExerciseMedia } from './ExerciseMedia.tsx'
import { chartValueText, exerciseDetail } from './exercise-detail-model.ts'
import { MuscleMap } from './MuscleMap.tsx'

/** One exercise: media, tags, muscles, "How to", and your history with the PR session. */
export function ExerciseDetailScreen({ exerciseId }: { exerciseId: string }) {
  const view = useView()
  const nav = useNav()
  const unit = useUnit()
  const [metric, setMetric] = useState<'top' | 'e1rm'>('top')
  // Step 3e: which machine's history is shown; undefined is the model's default.
  const [machine, setMachine] = useState<string | null | undefined>(undefined)
  const detail = exerciseDetail(view, exerciseId, unit, machine)
  if (detail.status === 'missing')
    return (
      <Screen title="Exercise">
        <Empty title={detail.message} />
      </Screen>
    )
  const { exercise, history } = detail
  const showE1rm = metric === 'e1rm' && history !== null && history.offersE1rm
  return (
    <Screen title={exercise.name}>
      {detail.own && (
        <Button
          variant="secondary"
          title="Edit exercise"
          onPress={() => nav.push(<CustomExerciseScreen exerciseId={exercise.id} />)}
        />
      )}
      <ExerciseMedia exercise={exercise} />
      <Card>
        {detail.tags.map((tag) => (
          <ListRow key={tag.label} title={tag.label} value={tag.value} />
        ))}
      </Card>
      <MuscleMap exercise={exercise} />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          How to
        </Text>
        {detail.stepsEmpty !== null ? (
          <Text tone="secondary">{detail.stepsEmpty}</Text>
        ) : (
          detail.steps.map((step, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps are numbered by position
            <View key={i} style={styles.step}>
              <Text variant="number">{i + 1}.</Text>
              <Text style={styles.stepText}>{step}</Text>
            </View>
          ))
        )}
      </Card>
      {history !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Your history
          </Text>
          {history.machines.length > 1 && (
            <View style={styles.machines}>
              {history.machines.map((choice) => (
                <Chip
                  key={choice.id ?? 'none'}
                  label={choice.name}
                  accessibilityLabel={`History at ${choice.name}`}
                  selected={choice.id === history.machine}
                  onPress={() => setMachine(choice.id)}
                />
              ))}
            </View>
          )}
          <ListRow title="Best set" value={history.best} />
          <ListRow title="Last session" detail={history.last.date} value={history.last.sets} />
          {history.offersE1rm && (
            <View style={styles.toggle}>
              <Chip label="Top set" selected={!showE1rm} onPress={() => setMetric('top')} />
              <Chip label="Est. 1RM" selected={showE1rm} onPress={() => setMetric('e1rm')} />
            </View>
          )}
          <LineChart
            title={showE1rm ? 'Estimated 1-rep max' : 'Top set'}
            points={showE1rm ? history.chart.e1rm : history.chart.top}
            format={(value) => chartValueText(value, showE1rm ? unit : history.unit)}
          />
          {history.sessions.map((session) => (
            <ListRow
              key={session.workoutId}
              title={session.date}
              detail={session.sets}
              value={session.pr ? 'PR' : undefined}
            />
          ))}
        </Card>
      )}
    </Screen>
  )
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: spacing.sm },
  stepText: { flex: 1 },
  toggle: { flexDirection: 'row', gap: spacing.sm },
  machines: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
