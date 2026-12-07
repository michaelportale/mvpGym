import { fromKg, type PrMetric, type RuleId, sessionOffsetMinutes } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { durationLabel, loadWords, performanceLabel } from '../../a11y/labels.ts'
import { useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { ExportCard } from '../diagnostics/DiagnosticsScreen.tsx'
import { clockText, displayLoad, loadText, wallTime } from './format.ts'
import { nextTimeLines, nextTimeReason } from './next-time.ts'
import { finishSummary } from './session-model.ts'
import { useUnit } from './use-train.ts'

const METRIC: Record<PrMetric, string> = {
  e1rm: 'Best estimated max',
  load: 'Heaviest weight',
  assistance: 'Least assistance',
  reps: 'Most reps',
  volume: 'Best set volume',
}

/** After Finish: what the session added up to. */
export function FinishSummaryScreen({ workoutId }: { workoutId: string }) {
  const view = useView()
  const nav = useNav()
  const unit = useUnit()
  const summary = finishSummary(view, workoutId)
  const [why, setWhy] = useState<RuleId | null>(null)
  if (summary === null) {
    return (
      <Screen title="Workout">
        <Empty title="This workout is no longer here" />
      </Screen>
    )
  }
  const offset = sessionOffsetMinutes(summary.startedAt)
  const volume = Math.round(fromKg(summary.volume.kg, unit))
  const atLeast = summary.volume.partial ? 'at least ' : ''
  const span = summary.endedAt
    ? `, ${wallTime(summary.startedAt, offset)} to ${wallTime(summary.endedAt, offset)}`
    : ''
  return (
    <Screen title="Workout done">
      <Card>
        <Text variant="headline" accessibilityRole="header">
          {summary.name ?? 'Session'}
        </Text>
        <ListRow
          title="Time"
          value={`${clockText(summary.durationMs)}${span}`}
          valueLabel={`${durationLabel(summary.durationMs)}${span}`}
        />
        <ListRow title="Sets done" value={String(summary.setsDone)} />
        <ListRow
          title="Volume"
          value={`${atLeast}${volume} ${unit}`}
          valueLabel={`${atLeast}${loadWords({ value: volume, unit }, null)}`}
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
              value={`${loadText(pr.load, unit)}${pr.assisted ? ' assist' : ''} × ${pr.reps}`}
              valueLabel={performanceLabel(displayLoad(pr.load, unit), null, pr.reps)}
            />
          ))}
        </Card>
      )}
      <NextTime workoutId={workoutId} unit={unit} onWhy={setWhy} />
      <ExportCard />
      <Button title="Done" onPress={nav.pop} />
      <WhyThisSheet id={why} onClose={() => setWhy(null)} />
    </Screen>
  )
}

/** S10: one line per progressing item; the next session opens at these values. */
function NextTime({
  workoutId,
  unit,
  onWhy,
}: {
  workoutId: string
  unit: 'kg' | 'lb'
  onWhy: (id: RuleId) => void
}) {
  const lines = nextTimeLines(useView(), workoutId)
  if (lines.length === 0) return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Next time
      </Text>
      {lines.map((line) => (
        <View key={line.itemId} style={styles.line}>
          <ListRow
            title={line.exerciseName}
            value={`${loadText(line.load, unit)} × ${line.reps}`}
            valueLabel={performanceLabel(displayLoad(line.load, unit), null, line.reps)}
            detail={nextTimeReason(line)}
          />
          <WhyLink
            title="Why?"
            accessibilityLabel={`Why this for ${line.exerciseName}`}
            onPress={() => onWhy(line.why)}
          />
        </View>
      ))}
    </Card>
  )
}

const styles = StyleSheet.create({
  line: { gap: spacing.xxs },
})
