import { describe, expect, it } from 'vitest'
import { currentGymId, isAtGym, stationsByGym } from './gyms.ts'

const A = 'gym-a'
const B = 'gym-b'
const gyms = [
  { id: B, name: 'Uptown' },
  { id: A, name: 'Downtown' },
]

describe('currentGymId', () => {
  it('is the chosen gym while it exists', () => {
    expect(currentGymId({ currentGymId: B }, gyms)).toBe(B)
  })

  it('is the only gym when none is chosen or the chosen one is gone', () => {
    expect(currentGymId({ currentGymId: null }, [{ id: A }])).toBe(A)
    expect(currentGymId({ currentGymId: 'gone' }, [{ id: A }])).toBe(A)
    expect(currentGymId(undefined, [{ id: A }])).toBe(A)
  })

  it('is null with no gym, or with several and none chosen', () => {
    expect(currentGymId({ currentGymId: null }, [])).toBeNull()
    expect(currentGymId({ currentGymId: 'gone' }, gyms)).toBeNull()
    expect(currentGymId({}, gyms)).toBeNull()
  })
})

describe('isAtGym', () => {
  it('a station with no gym is at every gym, and with no current gym every station counts', () => {
    expect(isAtGym({ gymId: null }, A)).toBe(true)
    expect(isAtGym({}, A)).toBe(true)
    expect(isAtGym({ gymId: B }, null)).toBe(true)
  })

  it('a station at another gym is not here', () => {
    expect(isAtGym({ gymId: A }, A)).toBe(true)
    expect(isAtGym({ gymId: B }, A)).toBe(false)
  })
})

describe('stationsByGym', () => {
  const stations = [
    { id: '1', name: 'Rack', gymId: B },
    { id: '2', name: 'Cable', gymId: A },
    { id: '3', name: 'Bench', gymId: null },
    { id: '4', name: 'Old rack', gymId: 'gone' },
    { id: '5', name: 'Leg press', gymId: A },
  ]
  const shape = (currentId: string | null) =>
    stationsByGym(stations, gyms, currentId).map(
      (group) => `${group.gym?.name ?? 'Any gym'}: ${group.stations.map((s) => s.name).join(', ')}`,
    )

  it('puts the current gym first, then the others by name, then stations at no gym', () => {
    expect(shape(B)).toEqual([
      'Uptown: Rack',
      'Downtown: Cable, Leg press',
      'Any gym: Bench, Old rack',
    ])
    expect(shape(null)).toEqual([
      'Downtown: Cable, Leg press',
      'Uptown: Rack',
      'Any gym: Bench, Old rack',
    ])
  })

  it('leaves out a gym with no station and the any-gym group when it is empty', () => {
    expect(
      stationsByGym([{ id: '1', name: 'Rack', gymId: B }], gyms, A).map((g) => g.gym?.name),
    ).toEqual(['Uptown'])
  })
})
