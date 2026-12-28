import { useState } from 'react'
import { View } from 'react-native'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Card, ListRow, Sheet, Text, useAfterDismiss } from '../../ui/index.ts'
import { newRowId, useUnit } from '../train/use-train.ts'
import { CardHeader, HeaderButton } from './CardHeader.tsx'
import { exerciseCountText, moveRoutine, planRoutines } from './plan-model.ts'
import { createSubmitGuard, placeWorkout, type SubmitGuard } from './plan-sheet-model.ts'
import { ReorderRows } from './ReorderRows.tsx'
import { RoutineScreen } from './RoutineScreen.tsx'
import { planOf, weekdayLabel } from './schedule-model.ts'
import { useWriteFeedback } from './use-plan.ts'
import { NameStep } from './WorkoutPicker.tsx'
import { routineUses } from './week-model.ts'

/** Your routines: open one, make one, or put them in your own order. */
export function RoutinesCard() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const [reordering, setReordering] = useState(false)
  const routines = planRoutines(view)
  const inWeek = planOf(view)?.mode === 'week'
  const canReorder = routines.length > 1
  // Else reordering would come back by itself once there are two routines again.
  if (reordering && !canReorder) setReordering(false)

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
        <ReorderRows rows={routines} onMove={(id, delta) => moveRoutine(host.engine, id, delta)} />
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
