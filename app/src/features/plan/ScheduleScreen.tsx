import type { PlanMode, Weekday } from '@mvpgym/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { movedAnnouncement, moveLabel, moveRefusedAnnouncement } from '../../a11y/labels.ts'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Sheet, Text } from '../../ui/index.ts'
import { planRoutines } from './plan-model.ts'
import {
  addToLoop,
  DAY_NAME,
  type DayEntry,
  loopChoices,
  MODE_NAMES,
  moveInLoop,
  removeFromLoop,
  restartLoop,
  scheduleView,
  setDay,
  setMode,
  setWeekdayRoutine,
} from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'

const MODES: readonly PlanMode[] = ['week', 'rotation', 'none']

type Picking =
  | { kind: 'weekday'; day: Weekday }
  | { kind: 'date'; day: DayEntry }
  | { kind: 'loop' }

/** How you train: a fixed week, a rotating loop or none, and the next 14 days. */
export function ScheduleScreen() {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const feedback = useWriteFeedback()
  const [picking, setPicking] = useState<Picking | null>(null)
  const ctx = scheduleCtx()
  const schedule = scheduleView(view, ctx)
  const routines = planRoutines(view)

  if (schedule === null)
    return (
      <Screen title="How you train">
        <Empty title="Loading your plan" message="It arrives with the first sync." />
      </Screen>
    )

  const loopLength = schedule.loop.length

  async function chooseMode(mode: PlanMode) {
    let result = setMode(host.engine, mode, { confirmed: false }, scheduleCtx())
    if (result.status === 'confirm') {
      const ok = await confirm({
        title: 'Leave the rotation?',
        message: 'Your loop is kept, so you can switch back later.',
        confirmLabel: `Switch to ${MODE_NAMES[mode]}`,
      })
      if (!ok) return
      result = setMode(host.engine, mode, { confirmed: true }, scheduleCtx())
    }
    if (result.status !== 'confirm') feedback.report(result, MODE_NAMES[mode])
  }

  function moveLoop(id: string, name: string, index: number, direction: 'up' | 'down') {
    const to = index + (direction === 'up' ? -1 : 1)
    if (to < 0 || to >= loopLength) {
      announcer.say(moveRefusedAnnouncement(name, direction))
      return
    }
    if (feedback.report(moveInLoop(host.engine, id, direction === 'up' ? -1 : 1, scheduleCtx())))
      announcer.say(movedAnnouncement(name, to + 1))
  }

  async function startOver() {
    const ok = await confirm({
      title: 'Start the loop over?',
      message: 'Nothing you trained before now counts toward the new pass.',
      confirmLabel: 'Start over',
    })
    if (ok) feedback.report(restartLoop(host.engine, scheduleCtx()), 'The loop starts over')
  }

  function pick(value: string | 'rest' | null) {
    if (picking === null) return
    const c = scheduleCtx()
    if (picking.kind === 'weekday')
      feedback.report(
        setWeekdayRoutine(host.engine, picking.day, value === 'rest' ? null : value, c),
      )
    else if (picking.kind === 'date')
      feedback.report(setDay(host.engine, picking.day.date, value, c))
    else if (value !== null && value !== 'rest') feedback.report(addToLoop(host.engine, value, c))
    setPicking(null)
  }

  const sheetTitle =
    picking === null
      ? ''
      : picking.kind === 'weekday'
        ? DAY_NAME[picking.day]
        : picking.kind === 'date'
          ? picking.day.label
          : 'Add to the loop'
  const choices = picking?.kind === 'loop' ? loopChoices(view) : routines

  return (
    <Screen title="How you train">
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      <Card>
        {MODES.map((mode) => (
          <ListRow
            key={mode}
            title={MODE_NAMES[mode]}
            selected={schedule.mode === mode}
            onPress={() => void chooseMode(mode)}
          />
        ))}
        <Text tone="secondary">{schedule.summary}</Text>
      </Card>

      {schedule.mode === 'week' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Your week
          </Text>
          {schedule.week.map((day) => (
            <ListRow
              key={day.day}
              title={day.label}
              value={day.name}
              accessibilityHint={`Choose the routine for ${DAY_NAME[day.day]}`}
              onPress={() => setPicking({ kind: 'weekday', day: day.day })}
            />
          ))}
        </Card>
      )}

      {schedule.mode === 'rotation' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Your loop
          </Text>
          {schedule.loop.length === 0 && (
            <Empty title="The loop is empty" message="Add routines in the order you train them." />
          )}
          {schedule.loop.map((entry, index) => (
            <View key={entry.id} style={styles.entry}>
              <ListRow
                title={entry.name}
                value={entry.next ? 'Next' : entry.done ? 'Done this pass' : undefined}
              />
              <View style={styles.actions}>
                <Button
                  variant="secondary"
                  title="Up"
                  accessibilityLabel={moveLabel(entry.name, 'up')}
                  disabled={index === 0}
                  onPress={() => moveLoop(entry.id, entry.name, index, 'up')}
                />
                <Button
                  variant="secondary"
                  title="Down"
                  accessibilityLabel={moveLabel(entry.name, 'down')}
                  disabled={index === schedule.loop.length - 1}
                  onPress={() => moveLoop(entry.id, entry.name, index, 'down')}
                />
                <Button
                  variant="secondary"
                  title="Remove"
                  accessibilityLabel={`Remove ${entry.name} from the loop`}
                  onPress={() =>
                    feedback.report(removeFromLoop(host.engine, entry.id, scheduleCtx()))
                  }
                />
              </View>
            </View>
          ))}
          {loopChoices(view).length > 0 && (
            <Button
              variant="secondary"
              title="Add a routine"
              onPress={() => setPicking({ kind: 'loop' })}
            />
          )}
          {schedule.loopStarted && schedule.loop.length > 0 && (
            <Button
              variant="secondary"
              title="Start the loop over"
              onPress={() => void startOver()}
            />
          )}
        </Card>
      )}

      {schedule.mode !== 'none' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Next 14 days
          </Text>
          {schedule.days.map((day) => (
            <ListRow
              key={day.date}
              title={day.label}
              detail={day.pinned ? 'Changed for this day' : undefined}
              value={day.line}
              accessibilityHint="Train something else or rest on this day"
              onPress={() => setPicking({ kind: 'date', day })}
            />
          ))}
        </Card>
      )}

      <Sheet visible={picking !== null} title={sheetTitle} onClose={() => setPicking(null)}>
        <View style={styles.sheet}>
          {picking?.kind === 'date' && (
            <ListRow
              title="As planned"
              selected={picking.day.value === null}
              onPress={() => pick(null)}
            />
          )}
          {choices.map((routine) => (
            <ListRow
              key={routine.id}
              title={routine.name}
              selected={
                picking?.kind === 'weekday'
                  ? schedule.week.find((d) => d.day === picking.day)?.routineId === routine.id
                  : picking?.kind === 'date'
                    ? picking.day.value === routine.id
                    : undefined
              }
              onPress={() => pick(routine.id)}
            />
          ))}
          {picking?.kind !== 'loop' && (
            <ListRow
              title="Rest"
              selected={
                picking?.kind === 'weekday'
                  ? schedule.week.find((d) => d.day === picking.day)?.routineId === null
                  : picking?.kind === 'date'
                    ? picking.day.value === 'rest'
                    : undefined
              }
              onPress={() => pick('rest')}
            />
          )}
        </View>
      </Sheet>
    </Screen>
  )
}

const styles = StyleSheet.create({
  entry: { gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  sheet: { gap: spacing.sm, paddingBottom: spacing.lg },
})
