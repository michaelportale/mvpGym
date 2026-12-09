import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { GymScreen } from './GymScreen.tsx'
import { gymsOf, stationGroups } from './gyms-model.ts'
import { StationScreen } from './StationScreen.tsx'
import { LOAD_CONVENTIONS } from './stations-model.ts'

/** Your stations by gym, the gym you are at first; then your gyms. */
export function StationsScreen() {
  const view = useView()
  const nav = useNav()
  const groups = stationGroups(view)
  const gyms = gymsOf(view)
  return (
    <Screen title="Stations">
      <Button title="New station" onPress={() => nav.push(<StationScreen stationId={null} />)} />
      {groups.length === 0 && (
        <Empty
          title="No stations yet"
          message="Add the machines you use, then pick one on a routine exercise."
        />
      )}
      {groups.map((group) => (
        <Card key={group.gymId ?? 'any'}>
          {group.title !== null && (
            <Text variant="headline" accessibilityRole="header">
              {group.title}
            </Text>
          )}
          {group.stations.map((station) => (
            <ListRow
              key={station.id}
              title={station.name}
              detail={`${station.exerciseIds.length} ${station.exerciseIds.length === 1 ? 'exercise' : 'exercises'} · ${
                LOAD_CONVENTIONS.find((c) => c.id === station.loadConvention)?.name ?? ''
              }`}
              onPress={() => nav.push(<StationScreen stationId={station.id} />)}
            />
          ))}
        </Card>
      ))}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Gyms
        </Text>
        {gyms.length === 0 && (
          <Text tone="secondary">
            Train in more than one place? Add each gym, then set which gym a station is in.
          </Text>
        )}
        {gyms.map((gym) => (
          <ListRow
            key={gym.id}
            title={gym.name}
            detail={gym.note ?? undefined}
            accessibilityHint="Rename or delete this gym"
            onPress={() => nav.push(<GymScreen gymId={gym.id} />)}
          />
        ))}
        <Button
          variant="secondary"
          title="New gym"
          onPress={() => nav.push(<GymScreen gymId={null} />)}
        />
      </Card>
    </Screen>
  )
}
