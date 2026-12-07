import { useState } from 'react'

export interface AfterDismiss {
  /** Remembers one action to run when the sheet has closed; a later call replaces it. */
  later(action: () => void): void
  /** Pass to Sheet's onDismissed: runs the remembered action once, then forgets it. */
  dismissed(): void
}

/**
 * An action deferred until a sheet has finished closing (iOS Modal onDismiss). Pushing a screen
 * while a sheet is still closing hides the screen under it mid-dismissal, and the stack then
 * stops taking touches; so a sheet button that opens a screen closes the sheet and asks for later.
 */
export function createAfterDismiss(): AfterDismiss {
  let pending: (() => void) | null = null
  return {
    later(action) {
      pending = action
    },
    dismissed() {
      const action = pending
      pending = null
      action?.()
    },
  }
}

/** createAfterDismiss for a component: the same object for the component's life. */
export function useAfterDismiss(): AfterDismiss {
  const [after] = useState(createAfterDismiss)
  return after
}
