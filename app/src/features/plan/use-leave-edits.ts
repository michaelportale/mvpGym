import { useRef } from 'react'
import { useHoldLeave } from '../../nav/nav-context.ts'
import { confirm } from '../../ui/index.ts'
import { createSubmitGuard } from './plan-sheet-model.ts'

/**
 * For a screen that edits a draft: asks before unsaved changes are dropped, by Back (`leave`) or by
 * its tab going to its root. `submit` is one guard for every way out, saving and deleting included,
 * so a double tap neither asks twice nor leaves two screens. `isEdited` must read the latest draft.
 */
export function useLeaveEdits(isEdited: () => boolean, message: string) {
  const { current: submit } = useRef(createSubmitGuard())
  function leave(go: () => void) {
    submit(async () => {
      const ok =
        !isEdited() ||
        (await confirm({
          title: 'Discard changes?',
          message,
          confirmLabel: 'Discard',
          destructive: true,
        }))
      if (ok) go()
      return ok
    })
  }
  useHoldLeave(leave)
  return { submit, leave }
}
