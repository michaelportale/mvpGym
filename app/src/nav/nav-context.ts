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
   * Asks this screen before a second tap on its own tab drops it for the tab's root; returns how to
   * stop. Other tabs need no asking, as a hidden screen keeps its state.
   */
  holdLeave(ask: AskToLeave): () => void
  /** True below a stack's root: the header shows Back. */
  canGoBack: boolean
  /** Push Settings; null where there is no gear (pushed screens, or Settings as the root). */
  openSettings: (() => void) | null
  /** Switch tabs, e.g. to Train from a notification or a Start button. */
  switchTab(tab: TabId): void
  /** True when the tab bar is on screen (it then owns the bottom safe-area inset). */
  hasTabBar: boolean
  /**
   * False for a hidden entry (another tab, or under the top of its stack): its `useView` holds
   * still until it shows again. Services and detached screens are always on screen.
   */
  onScreen: boolean
}

/** Outside a navigator (the login screen): no back, no gear, no tab bar. */
const DETACHED: Nav = {
  push: () => {},
  pop: () => {},
  holdLeave: () => () => {},
  canGoBack: false,
  openSettings: null,
  switchTab: () => {},
  hasTabBar: false,
  onScreen: true,
}

export const NavContext = createContext<Nav>(DETACHED)

export const useNav = (): Nav => use(NavContext)

/** Has the navigator call `ask` instead of dropping this screen (see Nav.holdLeave). */
export function useHoldLeave(ask: AskToLeave): void {
  const { holdLeave, onScreen } = useNav()
  // Every render, so the question is always about what the screen holds now.
  // A covered screen has no say.
  useEffect(() => (onScreen ? holdLeave(ask) : undefined))
}
