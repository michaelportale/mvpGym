import { pyramidLabel } from '@mvpgym/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { movedAnnouncement, moveLabel, moveRefusedAnnouncement } from '../../a11y/labels.ts'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  confirm,
  Empty,
  ListRow,
  Screen,
  Sheet,
  Text,
  TextField,
  useAfterDismiss,
  useLatest,
} from '../../ui/index.ts'
import { lookupOf } from '../train/session-model.ts'
import { newRowId, useStartSession, useUnit } from '../train/use-train.ts'
import { CustomExerciseScreen } from './CustomExerciseScreen.tsx'
import { ExercisePickerSheet } from './ExercisePickerSheet.tsx'
import { ItemScreen } from './ItemScreen.tsx'
import { RULE_NAMES } from './item-model.ts'
import {
  addExerciseItem,
  deleteRoutine,
  duplicateRoutine,
  moveItem,
  renameRoutine,
  routineOf,
} from './plan-model.ts'
import { deleteText } from './plan-sheet-model.ts'
import { stationName } from './stations-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'

/** One routine: its exercises in order, add, reorder, start, rename, duplicate and delete. */
export function RoutineScreen({ routineId }: { routineId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const afterPicker = useAfterDismiss()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const start = useStartSession()
  const feedback = useWriteFeedback()
  const [picking, setPicking] = useState(false)
  const [renaming, setRenaming, latestRenaming] = useLatest<string | null>(null)
  const routine = routineOf(view, routineId)
  const lookup = lookupOf(view)

  if (routine === null)
    return (
      <Screen title="Routine">
        <Empty title="This routine was deleted." />
      </Screen>
    )
  const name = routine.name
  const items = routine.items
  const nameOf = (exerciseId: string) =>
    lookup(exerciseId)?.name ?? 'Exercise no longer in your library'

  function add(exerciseId: string) {
    setPicking(false)
    const result = addExerciseItem(host.engine, routineId, exerciseId, unit, { newId: newRowId })
    const added = lookupOf(host.engine.view())(exerciseId)?.name ?? 'Exercise'
    feedback.report(result, `${added} added`)
  }

  function move(itemId: string, exerciseName: string, index: number, direction: 'up' | 'down') {
    const to = index + (direction === 'up' ? -1 : 1)
    if (to < 0 || to >= items.length) {
      announcer.say(moveRefusedAnnouncement(exerciseName, direction))
      return
    }
    if (feedback.report(moveItem(host.engine, itemId, to)))
      announcer.say(movedAnnouncement(exerciseName, to + 1))
  }

  function saveName() {
    const typed = latestRenaming()
    if (typed === null) return
    const result = renameRoutine(host.engine, routineId, typed)
    if (result.status === 'refused') {
      feedback.report({ status: 'refused', reason: 'Enter a name for the routine.' })
      return
    }
    if (feedback.report(result, 'Renamed')) setRenaming(null)
  }

  function duplicate() {
    const result = duplicateRoutine(host.engine, routineId, { newId: newRowId })
    if (feedback.report(result) && result.status === 'saved') {
      const copy = routineOf(host.engine.view(), result.id)
      announcer.success(`${copy?.name ?? 'Copy'} made`)
      nav.push(<RoutineScreen routineId={result.id} />)
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Delete ${name}?`,
      message: deleteText(host.engine.view(), routineId, scheduleCtx().today),
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (feedback.report(deleteRoutine(host.engine, routineId, scheduleCtx()), `${name} deleted`))
      nav.pop()
  }

  function startRoutine() {
    const outcome = start.fromRoutine(routineId)
    feedback.show(outcome.status === 'started' ? null : outcome.message)
  }

  return (
    <Screen title={name}>
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      {items.length > 0 && <Button title={`Start ${name}`} onPress={startRoutine} />}
      <Card>
        {items.length === 0 && (
          <Empty title="No exercises yet" message="Add the first exercise for this routine." />
        )}
        {items.map((item, index) => {
          const exerciseName = nameOf(item.exerciseId)
          const station = stationName(view, item.stationId)
          const detail = [
            pyramidLabel(item),
            item.pyramid ? 'Pyramid' : RULE_NAMES[item.progression.kind],
            station,
          ]
            .filter((part) => part !== null)
            .join(' · ')
          return (
            <View key={item.id} style={styles.item}>
              <ListRow
                title={exerciseName}
                detail={detail}
                accessibilityHint="Edits sets, reps, rest and progression"
                onPress={() => nav.push(<ItemScreen itemId={item.id} />)}
              />
              <View style={styles.actions}>
                <Button
                  variant="secondary"
                  title="Up"
                  accessibilityLabel={moveLabel(exerciseName, 'up')}
                  disabled={index === 0}
                  onPress={() => move(item.id, exerciseName, index, 'up')}
                />
                <Button
                  variant="secondary"
                  title="Down"
                  accessibilityLabel={moveLabel(exerciseName, 'down')}
                  disabled={index === items.length - 1}
                  onPress={() => move(item.id, exerciseName, index, 'down')}
                />
              </View>
            </View>
          )
        })}
        <Button variant="secondary" title="Add exercise" onPress={() => setPicking(true)} />
      </Card>
      <Card>
        <Button variant="secondary" title="Rename" onPress={() => setRenaming(name)} />
        <Button variant="secondary" title="Duplicate" onPress={duplicate} />
        <Button variant="destructive" title={`Delete ${name}`} onPress={() => void remove()} />
      </Card>
      <ExercisePickerSheet
        visible={picking}
        title="Add exercise"
        onClose={() => setPicking(false)}
        onDismissed={afterPicker.dismissed}
        onPick={add}
        onNew={() => {
          afterPicker.later(() =>
            nav.push(<CustomExerciseScreen exerciseId={null} onCreated={add} />),
          )
          setPicking(false)
        }}
      />
      <Sheet
        visible={renaming !== null}
        title="Rename routine"
        liftForKeyboard
        onClose={() => setRenaming(null)}
      >
        <View style={styles.sheet}>
          {feedback.error !== null && <Text tone="danger">{feedback.error}</Text>}
          <TextField
            label="Routine name"
            value={renaming ?? ''}
            onChangeText={setRenaming}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={saveName}
          />
          <Button title="Save name" onPress={saveName} />
        </View>
      </Sheet>
    </Screen>
  )
}

const styles = StyleSheet.create({
  item: { gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  sheet: { gap: spacing.md, paddingBottom: spacing.lg },
})
