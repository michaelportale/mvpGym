import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { ListRow } from '../../ui/index.ts'
import { GoalsScreen } from '../goals/GoalsScreen.tsx'
import { todayGoalsLine } from '../goals/goals-model.ts'

/** The goal and its daily targets in one row (step 4d); tapping opens Goals. */
export function GoalsTodayCard({ nowIso }: { nowIso: string }) {
  const view = useView()
  const nav = useNav()
  const line = todayGoalsLine(view, nowIso)
  return (
    <ListRow
      title={line.title}
      detail={line.detail}
      detailLabel={line.detail.replaceAll('kcal', 'calories').replaceAll(/(\d) g\b/g, '$1 grams')}
      accessibilityHint="Open your goals and targets"
      onPress={() => nav.push(<GoalsScreen />)}
    />
  )
}
