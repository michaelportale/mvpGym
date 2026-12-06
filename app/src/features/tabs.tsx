import type { ComponentType } from 'react'
import type { TabId } from '../nav/routes.ts'
import { DumbbellIcon, ExercisesIcon, PlanIcon, ProgressIcon, TodayIcon } from '../ui/index.ts'
import { ExercisesScreen } from './exercises/ExercisesScreen.tsx'
import { PlanScreen } from './plan/PlanScreen.tsx'
import { ProgressScreen } from './progress/ProgressScreen.tsx'
import { RemindersService } from './reminders/RemindersService.tsx'
import { TodayScreen } from './today/TodayScreen.tsx'
import { RestAlertsService } from './train/RestAlertsService.tsx'
import { TrainRoot } from './train/TrainRoot.tsx'

export interface TabDef {
  id: TabId
  /** Tab bar label and VoiceOver name. */
  title: string
  /** Decorative tab bar icon, drawn in the colour it is given (accent when selected). */
  Icon: ComponentType<{ color: string; size: number }>
  /** The tab's root screen; it renders its own <Screen>. */
  Root: ComponentType
  /**
   * Optional: rendered once, always mounted while signed in, with no UI (e.g. Train's rest alerts,
   * which reconcile at launch and open Train when an alert is tapped).
   */
  Service?: ComponentType
}

/**
 * Built tabs. Each feature task appends its entry; the navigator orders them by TAB_ORDER and
 * leaves out any tab not listed here. With none, Settings is the root and there is no tab bar.
 */
export const TABS: readonly TabDef[] = [
  { id: 'today', title: 'Today', Icon: TodayIcon, Root: TodayScreen, Service: RemindersService },
  { id: 'plan', title: 'Plan', Icon: PlanIcon, Root: PlanScreen },
  { id: 'train', title: 'Train', Icon: DumbbellIcon, Root: TrainRoot, Service: RestAlertsService },
  { id: 'progress', title: 'Progress', Icon: ProgressIcon, Root: ProgressScreen },
  { id: 'exercises', title: 'Exercises', Icon: ExercisesIcon, Root: ExercisesScreen },
]
