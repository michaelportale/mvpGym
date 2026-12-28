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
  LOOP_STATE,
  type LoopEntry,
  loopState,
  moveInLoop,
  restartLoop,
  restToday,
  rotationView,
} from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'
import { backToPlan, pinnedDates } from './week-model.ts'

const stateOf = (entry: LoopEntry) => {
  const state = loopState(entry)
  return state === null ? undefined : LOOP_STATE[state]
}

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
  // One for every change made on the card: a tap can flip a label or move a row under the finger.
  const submit = useRef(createSubmitGuard())
  const rotation = rotationView(view, ctx)
  if (rotation === null) return null
  const { loop } = rotation
  const canReorder = loop.length > 1
  // Else reordering would come back by itself once the loop has two workouts again.
  if (reordering && !canReorder) setReordering(false)
  // Resting today has its own button and line; listing it too would offer the same undo twice.
  const restShown = rotation.resting && loop.length > 0
  const pinned = pinnedDates(view, ctx).filter((day) => !(restShown && day.date === ctx.today))

  function save(outcome: Parameters<typeof feedback.report>[0], said: string): 'again' | 'refused' {
    if (!feedback.report(outcome, said)) return 'refused'
    haptics.play('saved')
    return 'again'
  }

  async function rest(asked: {
    date: string
    rest: boolean
  }): Promise<ReturnType<typeof save> | false> {
    let outcome = restToday(host.engine, asked, scheduleCtx())
    // Asks again if another workout was set for today while the question was open.
    while (outcome.status === 'confirm') {
      const { id, name } = outcome.replacing
      const ok = await confirm({
        title: `Replace ${name}?`,
        message: `Today becomes Rest. ${name} stays in your routines.`,
        confirmLabel: 'Rest today',
      })
      if (!ok) return false
      outcome = restToday(host.engine, { ...asked, replacing: id }, scheduleCtx())
    }
    return save(outcome, asked.rest ? 'Rest today' : 'Back to your rotation today')
  }

  function open(next: RotationSheetState) {
    feedback.clear()
    setSheet(next)
  }

  async function startOver(): Promise<ReturnType<typeof save> | false> {
    const ok = await confirm({
      title: 'Start the rotation over?',
      message: 'Nothing you trained before now counts toward the new pass.',
      confirmLabel: 'Start over',
    })
    return ok && save(restartLoop(host.engine, scheduleCtx()), 'The rotation starts over')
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
              title={rotation.resting ? 'Back to rotation today' : 'Rest today'}
              accessibilityHint={
                rotation.resting
                  ? 'Trains the next workout today instead of resting'
                  : 'Your rotation keeps its place'
              }
              onPress={() =>
                submit.current(() => rest({ date: ctx.today, rest: !rotation.resting }))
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
                  submit.current(() =>
                    save(backToPlan(host.engine, date, scheduleCtx()), `Back to plan, ${label}`),
                  )
                }
              />
            </View>
          ))}
        </View>
      )}
      {rotation.canStartOver && (
        <Button
          variant="secondary"
          title="Start the rotation over"
          onPress={() => submit.current(startOver)}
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
