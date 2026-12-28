import { createContext, type ReactElement, use, useEffect } from 'react'
import type { AskToLeave } from './leave-guards.ts'
import type { TabId } from './routes.ts'

/** What a screen can do with the navigator; each stack entry gets its own value. */
export interface Nav {
  /** Push a screen onto the current tab's stack. */
  push(screen: ReactElement): void
  /** Pop the current tab's top screen (never the root). */
  pop(): void
  /**
   * Asks this screen before its tab goes to its root and drops it (a second tap on the tab, or
   * `openRoot` from anywhere); returns how to stop. Switching tabs asks nothing, as a hidden
   * screen keeps its state.
   */
  holdLeave(ask: AskToLeave): () => void
  /** True below a stack's root: the header shows Back. */
  canGoBack: boolean
  /** Push Settings; null where there is no gear (pushed screens, or Settings as the root). */
  openSettings: (() => void) | null
  /** Switch tabs, keeping what was open there; on the current tab, go to its root. */
  switchTab(tab: TabId): void
  /**
   * Show a tab at its root, e.g. Train for the open session. Everything above the root is dropped.
   * Only a top screen that holds with `useHoldLeave` is shown and asked first; if it stays, the tab
   * stays on it. Any other unsaved edits are lost.
   */
  openRoot(tab: TabId): void
  /** True when the tab bar is on screen (it then owns the bottom safe-area inset). */
  hasTabBar: boolean
  /**
   * False for a hidden entry (another tab, or under the top of its stack): its `useView` holds
   * still until it shows again. Services and detached screens are always on screen.
   */
  onScreen: boolean
  /** True for the top of its own stack, also while its tab is hidden. */
  onTop: boolean
}

/** Outside a navigator (the login screen): no back, no gear, no tab bar. */
const DETACHED: Nav = {
  push: () => {},
  pop: () => {},
  holdLeave: () => () => {},
  canGoBack: false,
  openSettings: null,
  switchTab: () => {},
  openRoot: () => {},
  hasTabBar: false,
  onScreen: true,
  onTop: true,
}

export const NavContext = createContext<Nav>(DETACHED)

export const useNav = (): Nav => use(NavContext)

/** Has the navigator call `ask` instead of dropping this screen (see Nav.holdLeave). */
export function useHoldLeave(ask: AskToLeave): void {
  const { holdLeave, onTop } = useNav()
  // Every render, so the question is always about what the screen holds now.
  // A covered screen has no say; one on a hidden tab does, as `openRoot` can drop it from there.
  useEffect(() => (onTop ? holdLeave(ask) : undefined))
}
