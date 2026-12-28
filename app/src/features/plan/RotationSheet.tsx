import { type ReactNode, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, ListRow, Sheet, Text, useAfterDismiss } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId, useStartSession, useUnit } from '../train/use-train.ts'
import { exerciseCountText, routineOf } from './plan-model.ts'
import {
  assignedText,
  back,
  closeSheet,
  placeWorkout,
  type RotationSheetState,
  type RotationStep,
  rotationTitle,
  stepOf,
  toStep,
  type WorkoutChoice,
} from './plan-sheet-model.ts'
import { RoutineScreen } from './RoutineScreen.tsx'
import {
  addToLoop,
  LOOP_STATE,
  type LoopEntry,
  loopState,
  removeFromLoop,
  rotationView,
} from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'
import { WorkoutContents } from './WorkoutContents.tsx'
import { NameStep, WorkoutPicker } from './WorkoutPicker.tsx'
import { assignDay, planDay, setDates } from './week-model.ts'

/**
 * The rotation's one sheet: a workout of the loop, adding another, or setting a date. A change that
 * works closes it; one that does not says why and stays.
 */
export function RotationSheet({
  sheet,
  onSheet,
}: {
  /** Kept when closed, so it does not change while it slides away; null before the first tap. */
  sheet: RotationSheetState | null
  onSheet: (update: (sheet: RotationSheetState) => RotationSheetState) => void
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
  const { date, workout } = sheet
  const step = stepOf(sheet)
  const loop = rotationView(view, ctx)?.loop ?? []
  const routine = workout === null ? null : routineOf(view, workout.id)

  function close() {
    feedback.clear()
    onSheet(closeSheet)
  }

  function finish(outcome: Parameters<typeof feedback.report>[0], said: string): true | 'refused' {
    if (!feedback.report(outcome, said)) return 'refused'
    haptics.play('saved')
    close()
    return true
  }

  function place(choice: WorkoutChoice) {
    sheet?.submit(() => {
      const c = scheduleCtx()
      const placed = placeWorkout(
        host.engine,
        choice,
        (value) =>
          date === null
            ? addToLoop(host.engine, value, c)
            : assignDay(host.engine, date, value, 'just', c),
        { unit, newId: newRowId },
      )
      if (placed.status === 'saved' && choice.kind === 'new')
        after.later(() => nav.push(<RoutineScreen routineId={placed.value} />))
      const name = placed.status === 'saved' ? placed.name : ''
      return finish(
        placed,
        date === null ? `${name} added to your rotation` : assignedText(name, date, 'just', date),
      )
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

  function remove(routineId: string, name: string) {
    sheet?.submit(() =>
      finish(
        removeFromLoop(host.engine, routineId, scheduleCtx()),
        `${name} removed from your rotation`,
      ),
    )
  }

  function go(next: RotationStep, set: { date?: string } = {}) {
    sheet?.submit(() => {
      feedback.clear()
      onSheet((s) => (s.open ? toStep({ ...s, ...set }, next) : s))
      return 'again'
    })
  }

  const content =
    step === 'workout' ? (
      routine === null ? (
        <View style={styles.content}>
          <Text>{`${workout?.name} was deleted, so it is no longer in your rotation.`}</Text>
          <Button variant="secondary" title="Close" onPress={close} />
        </View>
      ) : (
        <WorkoutStep
          id={routine.id}
          name={routine.name}
          count={routine.items.length}
          entry={loop.find((entry) => entry.id === routine.id)}
          onStart={startWorkout}
          onEdit={edit}
          onRemove={remove}
        />
      )
    ) : step === 'dates' ? (
      <View style={styles.content}>
        <Text variant="secondary" tone="secondary">
          Pick a day to train something else or rest. Your rotation carries on after it.
        </Text>
        <View>
          {setDates(view, ctx).map((day) => (
            <ListRow
              key={day.date}
              title={day.label}
              // Under the date: beside it, a long name leaves the date no room.
              detail={day.name ?? undefined}
              accessibilityHint="Chooses a workout or Rest for this day"
              onPress={() => go('pick', { date: day.date })}
            />
          ))}
        </View>
      </View>
    ) : step === 'pick' ? (
      <WorkoutPicker
        view={view}
        allowRest={date !== null}
        exclude={date === null ? loop.map((entry) => entry.id) : []}
        current={date === null ? null : setTo(planDay(view, date, ctx))}
        onPick={place}
        onBuild={() => go('name')}
      />
    ) : (
      <NameStep submitTitle="Add workout" onSubmit={(name) => place({ kind: 'new', name })} />
    )
  // What it showed when it closed stays while it slides away, not what its change just made.
  if (sheet.open) shown.current = { title: rotationTitle(sheet, routine?.name ?? null), content }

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

/** What a date is set to, for the picker's tick. */
const setTo = (day: ReturnType<typeof planDay>): string | 'rest' | null =>
  day === null || !day.changed ? null : (day.routineId ?? 'rest')

function WorkoutStep({
  id,
  name,
  count,
  entry,
  onStart,
  onEdit,
  onRemove,
}: {
  id: string
  name: string
  count: number
  /** Its place in the loop; undefined once it was removed elsewhere. */
  entry: LoopEntry | undefined
  onStart: (routineId: string) => void
  onEdit: (routineId: string) => void
  onRemove: (routineId: string, name: string) => void
}) {
  const state = entry === undefined ? null : loopState(entry)
  const facts = [exerciseCountText(count), state === null ? null : LOOP_STATE[state]]
  return (
    <View style={styles.content}>
      <Text variant="secondary" tone="secondary">
        {facts.filter((fact) => fact !== null).join(', ')}
      </Text>
      <WorkoutContents routineId={id} />
      {count > 0 && (
        <Button title="Start" accessibilityLabel={`Start ${name}`} onPress={() => onStart(id)} />
      )}
      <Button
        variant={count > 0 ? 'secondary' : 'primary'}
        title={count > 0 ? 'Edit workout' : 'Add exercises'}
        accessibilityHint="Opens the workout"
        onPress={() => onEdit(id)}
      />
      {entry !== undefined && (
        <Button
          variant="secondary"
          title="Remove from rotation"
          accessibilityHint="Keeps it in your routines"
          onPress={() => onRemove(id, name)}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg, paddingBottom: spacing.lg },
})
