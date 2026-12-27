import { useRef, useState } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { colors, STACK_FONT_SCALE, spacing } from '../../theme/tokens.ts'
import { Button, confirm, ListRow, Text } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { HeaderButton } from './CardHeader.tsx'
import {
  createSubmitGuard,
  openAdd,
  openDates,
  openLoopWorkout,
  type RotationSheetState,
} from './plan-sheet-model.ts'
import { ReorderRows } from './ReorderRows.tsx'
import { RotationSheet } from './RotationSheet.tsx'
import {
  type LoopEntry,
  moveInLoop,
  restartLoop,
  restToday,
  rotationView,
  type ScheduleWrite,
} from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'
import { backToPlan, pinnedDates } from './week-model.ts'

const stateOf = (entry: LoopEntry) =>
  entry.next ? 'Next' : entry.done ? 'Done this pass' : undefined

/** The rotation: its workouts in order, resting today, and dates set to something else. */
export function RotationCard() {
  const host = useHost()
  const view = useView()
  const haptics = useHaptics()
  const feedback = useWriteFeedback()
  const ctx = useHomeCtx()
  const stacked = useWindowDimensions().fontScale >= STACK_FONT_SCALE
  const [reordering, setReordering] = useState(false)
  const [sheet, setSheet] = useState<RotationSheetState | null>(null)
  // A double tap would otherwise ask twice; never spent, as the button stays.
  const restarting = useRef(createSubmitGuard())
  const rotation = rotationView(view, ctx)
  if (rotation === null) return null
  const { loop } = rotation
  const canReorder = loop.length > 1
  // Resting today has its own button and line; listing it too would offer the same undo twice.
  const restShown = rotation.resting && loop.length > 0
  const pinned = pinnedDates(view, ctx).filter((day) => !(restShown && day.date === ctx.today))

  function save(outcome: ScheduleWrite, said: string) {
    if (feedback.report(outcome, said)) haptics.play('saved')
  }

  function open(next: RotationSheetState) {
    feedback.clear()
    setSheet(next)
  }

  async function startOver(): Promise<boolean> {
    const ok = await confirm({
      title: 'Start the loop over?',
      message: 'Nothing you trained before now counts toward the new pass.',
      confirmLabel: 'Start over',
    })
    if (ok) save(restartLoop(host.engine, scheduleCtx()), 'The loop starts over')
    return false
  }

  return (
    <>
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      {loop.length === 0 ? (
        <Text tone="secondary">
          Add workouts in the order you want to train them. Whenever you train, the next one is up.
        </Text>
      ) : (
        <View>
          <View style={styles.tally}>
            <Text variant="secondary" tone="secondary" style={styles.grow}>
              {rotation.tally}
            </Text>
            {canReorder && (
              <HeaderButton
                title={reordering ? 'Done' : 'Reorder'}
                accessibilityLabel={reordering ? 'Done reordering' : 'Reorder your rotation'}
                onPress={() => setReordering(!reordering)}
              />
            )}
          </View>
          {rotation.dated !== null && <Text style={styles.dated}>{rotation.dated}</Text>}
          {canReorder && reordering ? (
            <ReorderRows
              rows={loop}
              onMove={(id, delta) => moveInLoop(host.engine, id, delta, scheduleCtx())}
            />
          ) : (
            loop.map((entry) => (
              <ListRow
                key={entry.id}
                title={entry.name}
                // Beside the name, large text would squeeze it to a letter a line.
                {...(stacked ? { detail: stateOf(entry) } : { value: stateOf(entry) })}
                accessibilityHint="Shows the workout, to start, edit or remove it"
                onPress={() => open(openLoopWorkout(entry))}
              />
            ))
          )}
        </View>
      )}
      <Button
        variant={loop.length === 0 ? 'primary' : 'secondary'}
        title="Add workout"
        onPress={() => open(openAdd())}
      />
      <View style={styles.actions}>
        {loop.length > 0 && (
          <View style={styles.grow}>
            <Button
              variant="secondary"
              title={rotation.resting ? 'Undo rest today' : 'Rest today'}
              accessibilityHint={
                rotation.resting ? 'Goes back to your rotation' : 'Your rotation keeps its place'
              }
              onPress={() =>
                save(
                  restToday(host.engine, scheduleCtx()),
                  rotation.resting ? 'Back to your rotation today' : 'Rest today',
                )
              }
            />
          </View>
        )}
        <View style={styles.grow}>
          <Button
            variant="secondary"
            title="Set a date"
            accessibilityHint="Picks a workout or Rest for one of the next 14 days"
            onPress={() => open(openDates())}
          />
        </View>
      </View>
      {pinned.length > 0 && (
        <View>
          <Text variant="secondary" tone="secondary" accessibilityRole="header">
            Set for a date
          </Text>
          {pinned.map(({ date, label, name }) => (
            <View key={date} style={[styles.pinned, stacked && styles.pinnedStacked]}>
              <View
                accessible
                accessibilityLabel={`${label}, ${name}`}
                style={!stacked && styles.grow}
              >
                <Text>{name}</Text>
                <Text variant="secondary" tone="secondary">
                  {label}
                </Text>
              </View>
              <Button
                variant="secondary"
                title="Back to plan"
                accessibilityLabel={`Back to plan, ${label}`}
                accessibilityHint="Drops what is set for this date"
                onPress={() =>
                  save(backToPlan(host.engine, date, scheduleCtx()), `Back to plan, ${label}`)
                }
              />
            </View>
          ))}
        </View>
      )}
      {rotation.loopStarted && loop.length > 0 && (
        <Button
          variant="secondary"
          title="Start the loop over"
          onPress={() => restarting.current(startOver)}
        />
      )}
      <RotationSheet
        sheet={sheet}
        onSheet={(update) => setSheet((s) => (s === null ? null : update(s)))}
      />
    </>
  )
}

const styles = StyleSheet.create({
  tally: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.lg },
  dated: { paddingBottom: spacing.sm },
  grow: { flexGrow: 1, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  pinned: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  pinnedStacked: { flexDirection: 'column', alignItems: 'stretch' },
})
