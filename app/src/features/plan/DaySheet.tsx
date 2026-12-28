import { type ReactNode, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, confirm, ListRow, Sheet, Text, useAfterDismiss } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId, useStartSession, useUnit } from '../train/use-train.ts'
import { exerciseCountText } from './plan-model.ts'
import {
  assignedText,
  back,
  backToPlanText,
  closeSheet,
  type DaySheetState,
  dayActions,
  movedText,
  passedText,
  pickerCurrent,
  placeWorkout,
  type SheetStep,
  scopeLabels,
  sheetTitle,
  stepOf,
  toStep,
  type WorkoutChoice,
  wasDeleted,
} from './plan-sheet-model.ts'
import { RoutineScreen } from './RoutineScreen.tsx'
import { dateLabel } from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'
import { WorkoutContents } from './WorkoutContents.tsx'
import { NameStep, WorkoutPicker } from './WorkoutPicker.tsx'
import {
  assignDay,
  backToPlan,
  type DayScope,
  firstDate,
  moveDay,
  moveTargets,
  planDay,
  type WeekDay,
  weekdayHolds,
  weekShowing,
} from './week-model.ts'

/**
 * One day of the fixed week: what it holds, starting it, and every change to it, as steps of a
 * single sheet. A change that works closes the sheet; one that does not says why and stays.
 */
export function DaySheet({
  sheet,
  onSheet,
  onWeek,
}: {
  /** Kept when closed, so it does not change while it slides away; null before the first tap. */
  sheet: DaySheetState | null
  onSheet: (update: (sheet: DaySheetState) => DaySheetState) => void
  /** After planning a workout: the week where it first shows, when that is this one or next. */
  onWeek: (which: 0 | 1) => void
}) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const haptics = useHaptics()
  const unit = useUnit()
  const ctx = useHomeCtx()
  const feedback = useWriteFeedback()
  const after = useAfterDismiss()
  const start = useStartSession(() => after.later(() => nav.switchTab('train')))
  const shown = useRef<{ title: string; content: ReactNode }>({ title: '', content: null })
  if (sheet === null) return null
  const { date } = sheet
  const step = stepOf(sheet)
  const day = planDay(view, date, ctx)
  const holds = weekdayHolds(view, date)
  const from = sheet.past ? firstDate(view, date, ctx.today) : date

  function close() {
    feedback.clear()
    onSheet(closeSheet)
  }

  function go(next: SheetStep) {
    sheet?.submit(() => {
      feedback.clear()
      onSheet((s) => toStep(s, next))
      return 'again'
    })
  }

  function finish(outcome: Parameters<typeof feedback.report>[0], said: string): true | 'refused' {
    if (!feedback.report(outcome, said)) return 'refused'
    haptics.play('saved')
    close()
    return true
  }

  function place(choice: WorkoutChoice, scope: DayScope) {
    sheet?.submit(() => {
      const c = scheduleCtx()
      const placed = placeWorkout(
        host.engine,
        choice,
        (value) => assignDay(host.engine, date, value, scope, c),
        { unit, newId: newRowId },
      )
      if (placed.status === 'saved' && choice.kind === 'new')
        after.later(() => nav.push(<RoutineScreen routineId={placed.value} />))
      const week = weekShowing(host.engine.view(), date, scope, c.today)
      if (placed.status === 'saved' && week !== null) onWeek(week)
      const name = placed.status === 'saved' ? placed.name : ''
      const from = firstDate(host.engine.view(), date, c.today)
      return finish(placed, assignedText(name, date, scope, from))
    })
  }

  function startWorkout(routineId: string) {
    sheet?.submit(() => {
      const outcome = start.fromRoutine(routineId)
      if (outcome.status === 'started') close()
      else feedback.show(outcome.message)
      return outcome.status === 'started'
    })
  }

  function edit(routineId: string) {
    sheet?.submit(() => {
      after.later(() => nav.push(<RoutineScreen routineId={routineId} />))
      close()
      return true
    })
  }

  function unchange() {
    sheet?.submit(() => {
      const c = scheduleCtx()
      const outcome = backToPlan(host.engine, date, c)
      const now = planDay(host.engine.view(), date, c)
      return finish(outcome, now === null ? 'Back to plan' : backToPlanText(now))
    })
  }

  function move(to: string) {
    sheet?.submit(async () => {
      const asked = scheduleCtx()
      const target = moveTargets(host.engine.view(), date, asked).find((t) => t.date === to)
      if (target?.needsConfirm) {
        const ok = await confirm({
          title: `Replace ${target.name}?`,
          message: `${planDay(host.engine.view(), date, asked)?.name ?? sheet.name} takes its place on ${dateLabel(to)}. ${target.name} stays in your routines.`,
          confirmLabel: 'Replace',
        })
        if (!ok) return false
      }
      const c = scheduleCtx()
      const [source, there] = [date, to].map((d) => planDay(host.engine.view(), d, c))
      const said = source && there ? movedText(source, there) : 'Moved'
      return finish(moveDay(host.engine, date, to, c), said)
    })
  }

  const content =
    day === null ? (
      <Text tone="secondary">Your plan is loading.</Text>
    ) : wasDeleted(view, sheet) ? (
      <View style={styles.content}>
        <Text>{`${sheet.name} was deleted, so it is no longer planned here.`}</Text>
        <Button variant="secondary" title="Close" onPress={close} />
      </View>
    ) : step === 'day' ? (
      <DayStep day={day} onStart={startWorkout} onEdit={edit} onStep={go} onBackToPlan={unchange} />
    ) : step === 'pick' ? (
      <WorkoutPicker
        view={view}
        allowRest
        current={pickerCurrent(sheet, day, holds)}
        scope={{
          // The choices stay as tapped: past midnight "just" is refused with its reason rather
          // than quietly becoming every week.
          ...scopeLabels(date, from),
          passed: sheet.past ? passedText(date, from, holds) : null,
          value: sheet.scope,
          onChange: (scope) => {
            feedback.clear()
            onSheet((s) => ({ ...s, scope }))
          },
        }}
        onPick={(choice) => place(choice, sheet.scope)}
        onBuild={() => go('name')}
      />
    ) : step === 'name' ? (
      <NameStep
        submitTitle="Add workout"
        onSubmit={(name) => place({ kind: 'new', name }, sheet.scope)}
      />
    ) : step === 'rest' ? (
      <View style={styles.content}>
        <Button
          title={`Just ${dateLabel(date)}`}
          accessibilityLabel={`Rest just ${dateLabel(date)}`}
          onPress={() => place({ kind: 'rest' }, 'just')}
        />
        <Button
          variant="secondary"
          title={scopeLabels(date, date).every}
          accessibilityLabel={`Rest ${scopeLabels(date, date).every}`}
          onPress={() => place({ kind: 'rest' }, 'every')}
        />
      </View>
    ) : (
      <MoveStep day={day} targets={moveTargets(view, date, ctx)} onMove={move} />
    )
  // What it showed when it closed stays while it slides away, not the day its change just made.
  if (sheet.open) shown.current = { title: sheetTitle(sheet, day, holds), content }

  return (
    <Sheet
      visible={sheet.open}
      title={shown.current.title}
      closeLabel="Close"
      onClose={close}
      onDismissed={after.dismissed}
      onBack={
        sheet.steps.length > 1
          ? () => {
              feedback.clear()
              onSheet(back)
            }
          : undefined
      }
      step={step}
      error={feedback.error}
      liftForKeyboard={step === 'name'}
    >
      {shown.current.content}
    </Sheet>
  )
}

function DayStep({
  day,
  onStart,
  onEdit,
  onStep,
  onBackToPlan,
}: {
  day: WeekDay
  onStart: (routineId: string) => void
  onEdit: (routineId: string) => void
  onStep: (step: 'pick' | 'rest' | 'move') => void
  onBackToPlan: () => void
}) {
  const can = dayActions(day)
  const { routineId } = day
  const back = can.backToPlan && (
    <Button
      variant="secondary"
      title="Back to plan"
      accessibilityHint="Drops the change to this date"
      onPress={onBackToPlan}
    />
  )
  if (routineId === null)
    return (
      <View style={styles.content}>
        <Text>{day.changed ? 'Rest, just this day.' : 'Nothing is planned on this day now.'}</Text>
        <Button title="Add workout" onPress={() => onStep('pick')} />
        {back}
      </View>
    )
  const facts = [
    exerciseCountText(day.count),
    day.isToday ? 'Today' : null,
    day.done ? 'Done' : null,
    day.changed && !day.done ? 'Changed just this day' : null,
  ]
  return (
    <View style={styles.content}>
      <View>
        <Text variant="headline">{day.name}</Text>
        <Text variant="secondary" tone="secondary">
          {facts.filter((fact) => fact !== null).join(', ')}
        </Text>
      </View>
      <WorkoutContents routineId={routineId} />
      {can.start && (
        <Button
          title="Start"
          accessibilityLabel={`Start ${day.name}`}
          accessibilityHint="Starts it now, whichever day it is planned for"
          onPress={() => onStart(routineId)}
        />
      )}
      {(can.swap || can.move) && (
        <View style={styles.actions}>
          {can.swap && (
            <View style={styles.action}>
              <Button variant="secondary" title="Swap" onPress={() => onStep('pick')} />
            </View>
          )}
          {can.move && (
            <View style={styles.action}>
              <Button variant="secondary" title="Move" onPress={() => onStep('move')} />
            </View>
          )}
          {can.rest && (
            <View style={styles.action}>
              <Button variant="secondary" title="Rest" onPress={() => onStep('rest')} />
            </View>
          )}
        </View>
      )}
      {back}
      <Button
        variant={can.start ? 'secondary' : 'primary'}
        title={can.start ? 'Edit workout' : 'Add exercises'}
        accessibilityHint="Opens the workout"
        onPress={() => onEdit(routineId)}
      />
    </View>
  )
}

function MoveStep({
  day,
  targets,
  onMove,
}: {
  day: WeekDay
  targets: ReturnType<typeof moveTargets>
  onMove: (to: string) => void
}) {
  // A finished move empties the list a frame before the sheet starts to close.
  const listed = useRef(targets)
  if (targets.length > 0) listed.current = targets
  if (listed.current.length === 0)
    return <Text tone="secondary">There is no workout to move on this day now.</Text>
  return (
    <View style={styles.content}>
      <Text variant="secondary" tone="secondary">
        {day.past
          ? `${day.name} moves to the day you pick, and ${dateLabel(day.date)} becomes Rest.`
          : 'The two days swap. Pick a rest day to move it there.'}
      </Text>
      <View>
        {listed.current.map((target) => (
          <ListRow
            key={target.date}
            title={target.label}
            // Under the date: beside it, a long name leaves the date no room.
            detail={target.name}
            selected={false}
            onPress={() => onMove(target.date)}
          />
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg, paddingBottom: spacing.lg },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: { flexGrow: 1 },
})
