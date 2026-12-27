import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { movedAnnouncement, moveLabel, moveRefusedAnnouncement } from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, ListRow, Sheet, Text, useAfterDismiss } from '../../ui/index.ts'
import { newRowId, useUnit } from '../train/use-train.ts'
import { CardHeader, HeaderButton } from './CardHeader.tsx'
import { exerciseCountText, moveRoutine, planRoutines } from './plan-model.ts'
import { createSubmitGuard, placeWorkout, type SubmitGuard } from './plan-sheet-model.ts'
import { RoutineScreen } from './RoutineScreen.tsx'
import { planOf, weekdayLabel } from './schedule-model.ts'
import { useWriteFeedback } from './use-plan.ts'
import { NameStep } from './WorkoutPicker.tsx'
import { routineUses } from './week-model.ts'

/** Your routines: open one, make one, or put them in your own order. */
export function RoutinesCard() {
  const view = useView()
  const nav = useNav()
  const [reordering, setReordering] = useState(false)
  const routines = planRoutines(view)
  const inWeek = planOf(view)?.mode === 'week'
  const canReorder = routines.length > 1

  function detail(id: string, count: number): string {
    // Saved weekdays mean nothing to a rotation, so they show only while the week is followed.
    const days = inWeek ? routineUses(view, id).days.map(weekdayLabel).join(', ') : ''
    return days === '' ? exerciseCountText(count) : `${exerciseCountText(count)} · ${days}`
  }

  return (
    <Card>
      <CardHeader title="Your routines">
        {canReorder && (
          <HeaderButton
            title={reordering ? 'Done' : 'Reorder'}
            accessibilityLabel={reordering ? 'Done reordering' : 'Reorder your routines'}
            onPress={() => setReordering(!reordering)}
          />
        )}
        <NewRoutine />
      </CardHeader>
      {routines.length === 0 && (
        <Text variant="secondary" tone="secondary">
          None yet. Workouts you add to your plan show up here.
        </Text>
      )}
      {canReorder && reordering ? (
        <ReorderRows routines={routines} />
      ) : (
        <View>
          {routines.map((routine) => (
            <ListRow
              key={routine.id}
              title={routine.name}
              detail={detail(routine.id, routine.items.length)}
              accessibilityHint="Opens the routine to start or edit it"
              onPress={() => nav.push(<RoutineScreen routineId={routine.id} />)}
            />
          ))}
        </View>
      )}
    </Card>
  )
}

function ReorderRows({ routines }: { routines: readonly { id: string; name: string }[] }) {
  const host = useHost()
  const announcer = useAnnouncer()
  const feedback = useWriteFeedback()

  function move(id: string, name: string, direction: 'up' | 'down') {
    const result = moveRoutine(host.engine, id, direction === 'up' ? -1 : 1)
    if (result.status === 'unchanged') announcer.say(moveRefusedAnnouncement(name, direction))
    else if (feedback.report(result) && 'position' in result)
      announcer.say(movedAnnouncement(name, result.position + 1))
  }

  return (
    <View style={styles.rows}>
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      {routines.map(({ id, name }, index) => (
        <View key={id} style={styles.reorder}>
          <Text style={styles.name}>{name}</Text>
          <Button
            variant="secondary"
            title="Up"
            accessibilityLabel={moveLabel(name, 'up')}
            disabled={index === 0}
            onPress={() => move(id, name, 'up')}
          />
          <Button
            variant="secondary"
            title="Down"
            accessibilityLabel={moveLabel(name, 'down')}
            disabled={index === routines.length - 1}
            onPress={() => move(id, name, 'down')}
          />
        </View>
      ))}
    </View>
  )
}

/** "New": names a routine in a sheet, then opens it so exercises can be added. */
function NewRoutine() {
  const host = useHost()
  const nav = useNav()
  const haptics = useHaptics()
  const unit = useUnit()
  const feedback = useWriteFeedback()
  const after = useAfterDismiss()
  const [sheet, setSheet] = useState<{ open: boolean; count: number; submit: SubmitGuard }>(() => ({
    open: false,
    count: 0,
    submit: createSubmitGuard(),
  }))

  function close() {
    feedback.clear()
    setSheet((s) => ({ ...s, open: false }))
  }

  function create(name: string) {
    sheet.submit(() => {
      const made = placeWorkout(host.engine, { kind: 'new', name }, () => ({ status: 'saved' }), {
        unit,
        newId: newRowId,
      })
      if (!feedback.report(made, `${name.trim()} created`) || made.status !== 'saved') return false
      haptics.play('saved')
      after.later(() => nav.push(<RoutineScreen routineId={made.value} />))
      close()
      return true
    })
  }

  return (
    <>
      <HeaderButton
        title="+ New"
        accessibilityLabel="New routine"
        accessibilityHint="Asks for its name, then opens it"
        onPress={() =>
          setSheet((s) => ({ open: true, count: s.count + 1, submit: createSubmitGuard() }))
        }
      />
      <Sheet
        visible={sheet.open}
        title="New routine"
        closeLabel="Close"
        error={feedback.error}
        liftForKeyboard
        onClose={close}
        onDismissed={after.dismissed}
      >
        <NameStep key={sheet.count} submitTitle="Create routine" onSubmit={create} />
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  rows: { gap: spacing.sm },
  reorder: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  name: { flexGrow: 1, flexShrink: 1 },
})
