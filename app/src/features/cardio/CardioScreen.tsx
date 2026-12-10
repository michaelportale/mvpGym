import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import { CardioSessionScreen } from './CardioSessionScreen.tsx'
import { cardioRows } from './cardio-model.ts'
import { GymCardioScreen } from './GymCardioScreen.tsx'

/** Runs, rides and swims from Apple Health, and cardio logged on a gym machine. */
export function CardioScreen() {
  const view = useView()
  const nav = useNav()
  const rows = cardioRows(view, accountFrom(view.list('settings'))?.unit ?? 'kg')
  return (
    <Screen title="Cardio">
      <Button title="Log gym cardio" onPress={() => nav.push(<GymCardioScreen />)} />
      {rows.length === 0 ? (
        <Empty
          title="No cardio yet"
          message="Log a session on a gym machine here. Runs, rides and swims come in from Apple Health: turn it on in Settings."
        />
      ) : (
        <Card>
          {rows.map((row) => (
            <ListRow
              key={row.id}
              title={row.title}
              detail={row.detail}
              detailLabel={row.detail.replaceAll('bpm', 'beats a minute')}
              onPress={() => nav.push(<CardioSessionScreen sessionId={row.id} />)}
            />
          ))}
        </Card>
      )}
      <Text variant="caption" tone="secondary">
        Sessions from Apple Health are imported once. Deleting one here keeps it in Health and it is
        not imported again.
      </Text>
    </Screen>
  )
}
