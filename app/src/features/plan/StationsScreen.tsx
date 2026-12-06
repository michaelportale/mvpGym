import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen } from '../../ui/index.ts'
import { StationScreen } from './StationScreen.tsx'
import { LOAD_CONVENTIONS, stationsOf } from './stations-model.ts'

/** Your gym's stations, by name. */
export function StationsScreen() {
  const view = useView()
  const nav = useNav()
  const stations = stationsOf(view)
  return (
    <Screen title="Stations">
      <Button title="New station" onPress={() => nav.push(<StationScreen stationId={null} />)} />
      {stations.length === 0 ? (
        <Empty
          title="No stations yet"
          message="Add the machines you use, then pick one on a routine exercise."
        />
      ) : (
        <Card>
          {stations.map((station) => (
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
      )}
    </Screen>
  )
}
