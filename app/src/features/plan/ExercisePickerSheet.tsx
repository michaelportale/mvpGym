import { Button, Sheet } from '../../ui/index.ts'
import { ExercisePickerList } from '../exercises/ExerciseSearch.tsx'

/** The Exercises list in picker mode (yours tagged "Yours"); tapping one returns its id. */
export function ExercisePickerSheet({
  visible,
  title,
  onClose,
  onDismissed,
  onPick,
  onNew,
}: {
  visible: boolean
  title: string
  onClose: () => void
  /** Once the sheet has closed; see useAfterDismiss. */
  onDismissed?: () => void
  onPick: (exerciseId: string) => void
  /** "New exercise": the caller opens the custom exercise form. */
  onNew?: () => void
}) {
  return (
    <Sheet visible={visible} title={title} onClose={onClose} onDismissed={onDismissed}>
      {visible && (
        <ExercisePickerList
          onPick={onPick}
          blankHeader={
            onNew === undefined ? undefined : (
              <Button variant="secondary" title="New exercise" onPress={onNew} />
            )
          }
        />
      )}
    </Sheet>
  )
}
