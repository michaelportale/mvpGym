import { Sheet } from '../../ui/index.ts'
import { ExercisePickerList } from '../exercises/ExerciseSearch.tsx'

/** The Exercises list in picker mode (yours tagged "Yours"); tapping one returns its id. */
export function ExercisePickerSheet({
  visible,
  title,
  onClose,
  onPick,
}: {
  visible: boolean
  title: string
  onClose: () => void
  onPick: (exerciseId: string) => void
}) {
  return (
    <Sheet visible={visible} title={title} onClose={onClose}>
      {visible && <ExercisePickerList onPick={onPick} />}
    </Sheet>
  )
}
