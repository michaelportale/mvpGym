import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { ListRow } from '../../ui/index.ts'
import { NutritionScreen } from '../body/NutritionScreen.tsx'
import { todayCard, todaySummary } from '../body/nutrition-model.ts'

/** Today's nutrition in one row (A11); tapping opens Nutrition to log or edit. */
export function NutritionTodayCard({ today }: { today: string }) {
  const view = useView()
  const nav = useNav()
  const card = todayCard(view, today)
  const line = todaySummary(card)
  return (
    <ListRow
      title={`Nutrition · ${card.typeText}`}
      detail={line}
      detailLabel={line.replaceAll('kcal', 'calories').replaceAll(/(\d) g\b/g, '$1 grams')}
      accessibilityHint={card.action === 'Log' ? "Log today's nutrition" : "Edit today's nutrition"}
      onPress={() => nav.push(<NutritionScreen />)}
    />
  )
}
