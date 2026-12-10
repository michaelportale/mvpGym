import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Card, ListRow, Text } from '../../ui/index.ts'
import { RunPlanScreen, useRunCtx } from './RunPlanScreen.tsx'
import { todayRuns } from './run-plan-model.ts'

/** Today: this week's runs still to do from the running plan. Nothing without a plan. */
export function RunsTodayCard() {
  const view = useView()
  const nav = useNav()
  const runs = todayRuns(view, useRunCtx())
  if (runs === null) return null
  return (
    <Card>
      <ListRow
        title={runs.title}
        accessibilityHint="Opens the running plan"
        onPress={() => nav.push(<RunPlanScreen goalId={runs.goalId} />)}
      />
      {runs.lines.map((line) => (
        <Text key={line}>{line}</Text>
      ))}
      {runs.note !== null && <Text variant="secondary">{runs.note}</Text>}
    </Card>
  )
}
