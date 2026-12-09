/**
 * The gym the owner is at: the chosen one while it exists, else the only gym. Null means no gym
 * applies (none exist, or several and none chosen), and then every station counts.
 */
export function currentGymId(
  settings: { currentGymId?: string | null } | null | undefined,
  gyms: readonly { id: string }[],
): string | null {
  const chosen = settings?.currentGymId ?? null
  if (chosen !== null && gyms.some((gym) => gym.id === chosen)) return chosen
  return gyms.length === 1 ? (gyms[0]?.id ?? null) : null
}

/** A station with no gym is at every gym; with no current gym every station counts. */
export function isAtGym(station: { gymId?: string | null }, gymId: string | null): boolean {
  const own = station.gymId ?? null
  return gymId === null || own === null || own === gymId
}

export interface GymStations<Gym, Station> {
  /** Null: stations at no gym (any gym), including one whose gym no longer exists. */
  gym: Gym | null
  stations: Station[]
}

/**
 * Stations grouped by gym for a list or picker: the current gym first, the other gyms by name,
 * then the stations at no gym. Stations keep their given order; empty groups are left out.
 */
export function stationsByGym<
  Gym extends { id: string; name: string },
  Station extends { gymId?: string | null },
>(
  stations: readonly Station[],
  gyms: readonly Gym[],
  currentId: string | null,
): GymStations<Gym, Station>[] {
  const ordered = [...gyms].sort(
    (a, b) =>
      Number(b.id === currentId) - Number(a.id === currentId) || a.name.localeCompare(b.name),
  )
  const known = new Set(gyms.map((gym) => gym.id))
  const groups: GymStations<Gym, Station>[] = ordered.map((gym) => ({
    gym,
    stations: stations.filter((station) => station.gymId === gym.id),
  }))
  groups.push({
    gym: null,
    stations: stations.filter((station) => station.gymId == null || !known.has(station.gymId)),
  })
  return groups.filter((group) => group.stations.length > 0)
}
