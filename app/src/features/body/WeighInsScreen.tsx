import { useView } from '../../app-context.tsx'
import { Card, ListRow, Screen, Text } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { WeighInCard } from '../today/WeighInCard.tsx'
import { weighInHistory } from '../today/weigh-in-model.ts'
import { useUnit } from '../train/use-train.ts'

/** Weigh-ins (A6): today's entry and every past one, newest first. */
export function WeighInsScreen() {
  const view = useView()
  const unit = useUnit()
  const ctx = useHomeCtx()
  const rows = weighInHistory(view, unit)
  return (
    <Screen title="Weigh-ins" sync>
      <WeighInCard ctx={ctx} />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          All weigh-ins
        </Text>
        {rows.length === 0 ? (
          <Text tone="secondary">No weigh-ins yet.</Text>
        ) : (
          rows.map((row) => (
            <ListRow
              key={row.day}
              title={row.date}
              value={row.value}
              {...(row.health ? { detail: 'From Apple Health' } : {})}
            />
          ))
        )}
      </Card>
    </Screen>
  )
}
