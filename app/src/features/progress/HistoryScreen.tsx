import { useState } from 'react'
import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { createProgressModel, DEFAULT_RANGE } from './progress-model.ts'
import { WorkoutDetailScreen } from './WorkoutDetailScreen.tsx'

/** Rows added per "Show more", so a long history never renders all at once. */
const PAGE = 30

/** Every finished workout, newest first, a page at a time. */
export function HistoryScreen() {
  const view = useView()
  const nav = useNav()
  const ctx = useHomeCtx()
  const [model] = useState(createProgressModel)
  const [count, setCount] = useState(PAGE)
  const { all } = model.build(view, { ...ctx, range: DEFAULT_RANGE, weeksBack: 0 }).history
  if (all.length === 0)
    return (
      <Screen title="History" squawk="History">
        <Empty title="No finished workouts yet." />
      </Screen>
    )
  return (
    <Screen title="History" squawk="History">
      <Card>
        {all.slice(0, count).map((w) => (
          <ListRow
            key={w.id}
            title={w.title}
            detail={`${w.date} · ${w.detail}`}
            detailLabel={`${w.date}, ${w.spokenDetail}`}
            {...(w.prs === null ? {} : { value: w.prs })}
            onPress={() => nav.push(<WorkoutDetailScreen workoutId={w.id} />)}
          />
        ))}
      </Card>
      {all.length > count && (
        <Button
          variant="secondary"
          title={`Show ${Math.min(PAGE, all.length - count)} more`}
          onPress={() => setCount(count + PAGE)}
        />
      )}
    </Screen>
  )
}
