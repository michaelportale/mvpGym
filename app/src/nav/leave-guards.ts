/** Called instead of leaving; `go` leaves after all. */
export type AskToLeave = (go: () => void) => void

export interface LeaveGuards {
  /** Puts `ask` before leaving this stack's top screen; returns how to let go again. */
  hold(stack: string, ask: AskToLeave): () => void
  /** Leaves by `go`, or lets the screen holding the stack decide. */
  leave(stack: string, go: () => void): void
}

/** Lets a screen with unsaved edits be asked before the navigator drops it. */
export function createLeaveGuards(): LeaveGuards {
  const held = new Map<string, AskToLeave>()
  return {
    hold(stack, ask) {
      held.set(stack, ask)
      return () => {
        if (held.get(stack) === ask) held.delete(stack)
      }
    },
    leave(stack, go) {
      const ask = held.get(stack)
      if (ask === undefined) go()
      else ask(go)
    },
  }
}
