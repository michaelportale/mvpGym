import { fromKg, type PrMetric, type RuleId, sessionOffsetMinutes } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { durationLabel, loadWords, performanceLabel } from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useNow, useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { ExportCard } from '../diagnostics/DiagnosticsScreen.tsx'
import { SessionEffort } from '../load/EffortChips.tsx'
import { deviceNow } from './clock.ts'
import { clockText, loadText, prSetText, spokenLoad, wallTime } from './format.ts'
import { nextTimeLines, nextTimeReason } from './next-time.ts'
import { canReopen, type FinishUndo, finishSummary, reopenWorkout } from './session-model.ts'
import { newRowId, useSessionStore, useUnit } from './use-train.ts'

const METRIC: Record<PrMetric, string> = {
  e1rm: 'Best estimated max',
  load: 'Heaviest weight',
  assistance: 'Least assistance',
  reps: 'Most reps',
  volume: 'Best set volume',
}

const REOPEN_REFUSED = {
  open: 'Another workout is open. Finish or discard it first, then undo.',
  gone: 'This workout is already open again, or it was deleted.',
  failed: 'Not reopened. Your phone could not store that change. Try again.',
  expired: 'Undo is offered for 10 minutes after a finish. Correct it from Progress instead.',
} as const

/**
 * After Finish: what the session added up to. `undo` (that finish's Undo, held only by this
 * screen, so never offered after a relaunch) offers Undo finish for FINISH_UNDO_MS; it reopens
 * the workout and returns to the live session.
 */
export function FinishSummaryScreen({ workoutId, undo }: { workoutId: string; undo?: FinishUndo }) {
  const view = useView()
  const host = useHost()
  const nav = useNav()
  const unit = useUnit()
  const store = useSessionStore()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const summary = finishSummary(view, workoutId)
  const [why, setWhy] = useState<RuleId | null>(null)
  const [error, setError] = useState<string | null>(null)
  const now = useNow(15_000)
  const offerUndo = undo !== undefined && canReopen(undo, now)

  function reopen() {
    if (undo === undefined) return
    const result = reopenWorkout(
      host.engine,
      undo,
      { newId: newRowId },
      { now: deviceNow(), store },
    )
    if (result.status === 'reopened') {
      announcer.success('Workout reopened')
      nav.pop()
      return
    }
    if (result.status === 'failed') haptics.play('write-failed')
    const message = REOPEN_REFUSED[result.status]
    announcer.failure(message)
    setError(message)
  }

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
              value={prSetText(pr, unit).text}
              valueLabel={prSetText(pr, unit).label}
            />
          ))}
        </Card>
      )}
      {summary.endedAt !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            How hard was it?
          </Text>
          <SessionEffort target={{ table: 'workouts', id: workoutId }} />
        </Card>
      )}
      <NextTime workoutId={workoutId} unit={unit} onWhy={setWhy} />
      <ExportCard />
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      <Button title="Done" onPress={nav.pop} />
      {offerUndo && summary.endedAt !== null && (
        <Button
          variant="secondary"
          title="Undo finish"
          accessibilityLabel="Undo finish and reopen this workout"
          onPress={reopen}
        />
      )}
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
            value={`${loadText(line.load, unit, line.basis)} × ${line.reps}`}
            valueLabel={performanceLabel(
              spokenLoad(line.load, unit, line.basis),
              line.basis,
              line.reps,
            )}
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
