import { describe, expect, it } from 'vitest'
import { CATALOGUE } from './catalogue.ts'
import type { Exercise } from './exercise.ts'
import {
  chipOptions,
  closeMatches,
  editDistance,
  NO_FILTERS,
  normalize,
  STAPLE_LIFTS,
  searchExercises,
} from './exercise-search.ts'

// Synthetic ids, so no fixture is mistaken for a real staple lift.
const ex = (name: string, over: Partial<Exercise> = {}): Exercise => ({
  id: `test_${name.replace(/\W+/g, '_')}`,
  name,
  equipment: 'barbell',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'catalogue',
  ...over,
})

const names = (list: readonly Exercise[]) => list.map((e) => e.name)

const library = [
  ex('Barbell Bench Press'),
  ex('Bench Press'),
  ex('Dumbbell Bench Press', { equipment: 'dumbbell' }),
  ex('Incline Dumbbell Press', { equipment: 'dumbbell' }),
  ex('Barbell Squat', { primary: ['quads'] }),
  ex('Goblet Squat', { equipment: 'kettlebell', primary: ['quads'] }),
  ex('Romanian Deadlift', { primary: ['hamstrings'] }),
  ex('Stiff-Legged Barbell Deadlift', { primary: ['hamstrings'] }),
  ex('Barbell Deadlift', { primary: ['lower_back'] }),
  ex('Standing Military Press', { primary: ['shoulders'] }),
  ex('Cable Crossover', { equipment: 'cable', mechanic: 'isolation' }),
  ex('Pec Deck', { equipment: 'machine', mechanic: 'isolation' }),
  ex('Crêpe Row', { primary: ['middle_back'] }),
  ex('Hammer Curl', { equipment: 'dumbbell', primary: ['biceps'], mechanic: 'isolation' }),
  ex('Row', { primary: ['middle_back'] }),
]
const search = (query: string, own: readonly Exercise[] = []) =>
  names(searchExercises(query, own, NO_FILTERS, library))

describe('normalize', () => {
  it('lowercases, strips accents and splits on non-letters', () => {
    expect(normalize('  Crêpe  Stiff-Legged (EZ) ')).toEqual(['crepe', 'stiff', 'legged', 'ez'])
    expect(normalize('')).toEqual([])
  })
})

describe('editDistance', () => {
  it.each([
    ['squat', 'squat', 0],
    ['squat', 'sqaut', 1],
    ['deadlfit', 'deadlift', 1],
    ['bench', 'bnch', 1],
    ['', 'abc', 3],
    ['kitten', 'sitting', 3],
  ])('%s to %s is %i', (a, b, d) => {
    expect(editDistance(a, b, 5)).toBe(d)
  })

  it('stops at max + 1', () => {
    expect(editDistance('kitten', 'sitting', 1)).toBe(2)
    expect(editDistance('a', 'abcdefgh', 2)).toBe(3)
  })
})

describe('searchExercises', () => {
  it('search is case and accent insensitive', () => {
    expect(search('CREPE')).toEqual(['Crêpe Row'])
    expect(search('crêpe row')).toEqual(['Crêpe Row'])
  })

  it('every query word must match a name word', () => {
    expect(search('incline press')).toEqual(['Incline Dumbbell Press'])
    expect(search('incline squat')).toEqual([])
  })

  it('db and bb shorthand match dumbbell and barbell names', () => {
    expect(search('db press')).toEqual(['Dumbbell Bench Press', 'Incline Dumbbell Press'])
    expect(search('bb squat')).toEqual(['Barbell Squat'])
    // A goblet squat uses a kettlebell, but the word is not in its name.
    expect(search('kb')).toEqual([])
    expect(search('rdl')).toEqual(['Romanian Deadlift'])
    expect(search('sldl')).toEqual(['Stiff-Legged Barbell Deadlift'])
    expect(search('ohp')).toEqual(['Standing Military Press'])
  })

  it('a run-together query word matches two adjacent name words', () => {
    expect(search('benchpress')).toEqual([
      'Bench Press',
      'Barbell Bench Press',
      'Dumbbell Bench Press',
    ])
    expect(search('pressbench')).toEqual([])
  })

  it('plural query matches singular name', () => {
    expect(search('squats')).toEqual(['Goblet Squat', 'Barbell Squat'])
    expect(search('hammer curls')).toEqual(['Hammer Curl'])
    expect(search('presses')).toContain('Bench Press')
  })

  it('one typo allowed from four letters and two from seven, none below four', () => {
    expect(search('rw')).toEqual([])
    expect(search('rox')).toEqual([])
    expect(search('sqat')).toEqual(['Goblet Squat', 'Barbell Squat'])
    expect(search('sqaut')).toEqual(['Goblet Squat', 'Barbell Squat'])
    expect(search('sqxxt')).toEqual([])
    expect(search('deadlfit')).toEqual([
      'Barbell Deadlift',
      'Romanian Deadlift',
      'Stiff-Legged Barbell Deadlift',
    ])
    expect(search('dedlfit')).toHaveLength(3)
    expect(search('dexdlxfx')).toEqual([])
  })

  it('fuzzy never matches muscle or equipment words', () => {
    // "Pec Deck" is a chest machine; neither word is in its name.
    expect(search('chest')).toEqual([])
    expect(search('chesst')).toEqual([])
    expect(search('machin')).toEqual([])
  })

  it('an exact hit suppresses typo hits', () => {
    expect(search('row')).toEqual(['Row', 'Crêpe Row'])
    const withBench = [...library, ex('Bunch Press')]
    expect(names(searchExercises('bench', [], NO_FILTERS, withBench))).not.toContain('Bunch Press')
    expect(names(searchExercises('bunch', [], NO_FILTERS, withBench))).toEqual(['Bunch Press'])
  })

  it('exact full name ranks first then prefix then shorter names', () => {
    expect(search('bench press')).toEqual([
      'Bench Press',
      'Barbell Bench Press',
      'Dumbbell Bench Press',
    ])
    expect(search('barbell')).toEqual([
      'Barbell Squat',
      'Barbell Deadlift',
      'Barbell Bench Press',
      'Stiff-Legged Barbell Deadlift',
    ])
  })

  it('own exercises rank first while searching', () => {
    const mine = ex('Zercher Bench Press', { source: 'custom', id: 'mine' })
    expect(search('bench press', [mine])[0]).toBe('Zercher Bench Press')
  })

  it('an empty query lists everything, own first, then by name', () => {
    const mine = ex('Zzz Mine', { source: 'custom', id: 'mine' })
    const all = search('', [mine])
    expect(all).toHaveLength(library.length + 1)
    expect(all[0]).toBe('Zzz Mine')
    expect(all.slice(1)).toEqual([...names(library)].sort())
  })

  it('applies chip filters', () => {
    const filtered = searchExercises(
      'press',
      [],
      { muscle: 'chest', equipment: 'dumbbell', mechanic: null },
      library,
    )
    expect(names(filtered)).toEqual(['Dumbbell Bench Press', 'Incline Dumbbell Press'])
  })

  it('an equipment chip with no match for the muscle is ignored', () => {
    const filters = { muscle: 'quads' as const, equipment: 'cable' as const, mechanic: null }
    expect(names(searchExercises('', [], filters, library))).toEqual([
      'Barbell Squat',
      'Goblet Squat',
    ])
  })

  it('searches the real catalogue by default', () => {
    const hits = searchExercises('db shoulder press', [])
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((e) => e.name.includes('Dumbbell') && e.name.includes('Press'))).toBe(true)
    expect(searchExercises('', []).length).toBe(CATALOGUE.length)
  })
})

describe('searchExercises ranking by use and staple lifts', () => {
  const top = (query: string, used: ReadonlySet<string> = new Set()) =>
    names(searchExercises(query, [], NO_FILTERS, CATALOGUE, used).slice(0, 2))

  it('puts the staple lift first for a short query', () => {
    expect(top('bench')[0]).toBe('Barbell Bench Press - Medium Grip')
    expect(top('squat')[0]).toBe('Barbell Squat')
    expect(top('deadlift')[0]).toBe('Barbell Deadlift')
  })

  it('still puts an exact name first', () => {
    expect(top('bench dips')[0]).toBe('Bench Dips')
  })

  it('puts exercises you have logged before staple lifts', () => {
    expect(top('bench', new Set(['Bench_Dips']))).toEqual([
      'Bench Dips',
      'Barbell Bench Press - Medium Grip',
    ])
  })

  it('ranks typo-only hits by use and staples too', () => {
    expect(top('bnech')[0]).toBe('Barbell Bench Press - Medium Grip')
  })

  it('leaves the blank list in name order', () => {
    const blank = (used: ReadonlySet<string>) =>
      names(searchExercises('', [], NO_FILTERS, CATALOGUE, used).slice(0, 5))
    expect(blank(new Set(['Bench_Dips']))).toEqual(blank(new Set()))
  })

  it('keeps did-you-mean in edit-distance order, ignoring staples', () => {
    const near = names(closeMatches('squatt', CATALOGUE, 3))
    expect(near).not.toContain('Barbell Squat')
  })

  it('names only real catalogue exercises as staples', () => {
    const ids = new Set(CATALOGUE.map((e) => e.id))
    expect(STAPLE_LIFTS.filter((id) => !ids.has(id))).toEqual([])
  })
})

describe('closeMatches', () => {
  it('closeMatches finds a near miss and nothing for nonsense', () => {
    // Three edits from "deadlift": past the search rule, inside the widened one.
    expect(search('dexdlxfx')).toEqual([])
    expect(names(closeMatches('dexdlxfx', library))).toEqual([
      'Barbell Deadlift',
      'Romanian Deadlift',
      'Stiff-Legged Barbell Deadlift',
    ])
    expect(closeMatches('qzxvjk', library)).toEqual([])
    expect(closeMatches('qzxvjk wpfh', CATALOGUE)).toEqual([])
    expect(closeMatches('', library)).toEqual([])
  })

  it('returns at most the limit, closest first', () => {
    expect(closeMatches('sqxxt', library, 1)).toHaveLength(1)
    expect(names(closeMatches('presz', library)).slice(0, 2)).toEqual([
      'Bench Press',
      'Barbell Bench Press',
    ])
    expect(closeMatches('pres', CATALOGUE)).toHaveLength(5)
  })
})

describe('chipOptions', () => {
  it('chip options only list values present in the remaining set', () => {
    expect(chipOptions(library, { muscle: 'quads', equipment: null, mechanic: null })).toEqual({
      equipment: ['barbell', 'kettlebell'],
      mechanic: [],
    })
    expect(chipOptions(library, { muscle: 'chest', equipment: null, mechanic: null })).toEqual({
      equipment: ['barbell', 'dumbbell', 'machine', 'cable'],
      mechanic: ['compound', 'isolation'],
    })
    expect(chipOptions(library, { muscle: 'chest', equipment: 'barbell', mechanic: null })).toEqual(
      { equipment: ['barbell', 'dumbbell', 'machine', 'cable'], mechanic: [] },
    )
    expect(chipOptions([], NO_FILTERS)).toEqual({ equipment: [], mechanic: [] })
  })
})
