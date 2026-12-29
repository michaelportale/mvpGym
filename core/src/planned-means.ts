import type { LoadMeans } from './exercise.ts'
import { stationLoadMeans } from './load-meaning.ts'
import type { RowReader } from './replica.ts'
import { stationRow } from './training-schemas.ts'

/**
 * Step 3e: the meaning a set of a routine item is logged under at the item's station, for the
 * planner's per-machine history (undefined without a station: the exercise's own meaning). An
 * archived station still says how its numbers were read.
 */
export function plannedMeans(
  view: RowReader,
): (item: { stationId?: string | null }) => LoadMeans | undefined {
  return ({ stationId }) => {
    if (typeof stationId !== 'string') return undefined
    const station = stationRow.safeParse(view.readArchived('stations', stationId))
    return station.success ? stationLoadMeans(station.data) : undefined
  }
}
