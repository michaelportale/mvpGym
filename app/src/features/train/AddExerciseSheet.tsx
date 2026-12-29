import type { Exercise } from '@mvpgym/core'
import { useView } from '../../app-context.tsx'
import { ListRow, Sheet, Text } from '../../ui/index.ts'
import { ExercisePickerList } from '../exercises/ExerciseSearch.tsx'
import { setsText } from './format.ts'
import { lookupOf, missingItems } from './session-model.ts'
import { useSessionStore } from './use-train.ts'

/**
 * The Exercises list in picker mode; picking one adds it to the session. With the search blank,
 * the routine's exercises not yet in the session come first.
 */
export function AddExerciseSheet({
  visible,
  workoutId,
  onClose,
  onPick,
}: {
  visible: boolean
  workoutId: string
  onClose: () => void
  /** `itemId`: added back from the routine, so its sets are planned from history. */
  onPick: (exercise: Exercise, itemId?: string) => void
}) {
  const view = useView()
  const store = useSessionStore()
  const lookup = lookupOf(view)
  const fromRoutine = visible
    ? missingItems(view, workoutId, store).flatMap((item) => {
        const exercise = lookup(item.exerciseId)
        return exercise ? [{ item, exercise }] : []
      })
    : []
  const fromRoutineHeader =
    fromRoutine.length === 0 ? undefined : (
      <>
        <Text variant="headline" accessibilityRole="header">
          From this routine
        </Text>
        {fromRoutine.map(({ item, exercise }) => (
          <ListRow
            key={item.id}
            title={exercise.name}
            detail={`${setsText(item.targetSets)}, planned from your history`}
            accessibilityHint="Adds it back after the current exercise"
            onPress={() => onPick(exercise, item.id)}
          />
        ))}
        <Text variant="headline" accessibilityRole="header">
          All exercises
        </Text>
      </>
    )
  return (
    <Sheet visible={visible} title="Add exercise" onClose={onClose}>
      {visible && (
        <ExercisePickerList
          rowHint="Adds it after the current exercise"
          blankHeader={fromRoutineHeader}
          onPick={(exerciseId) => {
            const exercise = lookupOf(view)(exerciseId)
            if (exercise !== undefined) onPick(exercise)
          }}
        />
      )}
    </Sheet>
  )
}
