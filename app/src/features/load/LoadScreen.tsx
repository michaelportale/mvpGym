import { useView } from '../../app-context.tsx'
import { deviceOffset } from '../../time-words.ts'
import { Card, Screen, Text } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { loadWeekRows } from './load-model.ts'

/** Weekly training load: sessions, minutes, session load and time in heart-rate zones. */
export function LoadScreen() {
  const view = useView()
  const { today } = useHomeCtx()
  const rows = loadWeekRows(view, today, deviceOffset())
  return (
    <Screen title="Training load">
      <Text variant="secondary">
        Load is your effort rating (0 to 10) times the minutes, added up over lifting and cardio.
        Compare a week with your own earlier weeks; the number means nothing on its own.
      </Text>
      {rows.map((row) => (
        <Card key={row.key}>
          <Text variant="headline" accessibilityRole="header">
            {row.title}
          </Text>
          <Text>{row.detail}</Text>
          {row.note !== null && <Text variant="secondary">{row.note}</Text>}
          {row.zones !== null && <Text variant="secondary">{row.zones}</Text>}
          {row.zonesNote !== null && (
            <Text variant="caption" tone="secondary">
              {row.zonesNote}
            </Text>
          )}
        </Card>
      ))}
      <Text variant="caption" tone="secondary">
        There is no "acute to chronic" ratio here on purpose: the evidence does not support using
        one to predict injury. Zones counted from heart rate use assumed cutoffs.
      </Text>
    </Screen>
  )
}
