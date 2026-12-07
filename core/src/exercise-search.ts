import { CATALOGUE } from './catalogue.ts'
import { EQUIPMENT, type Equipment, type Exercise, type Muscle } from './exercise.ts'

export type Mechanic = 'compound' | 'isolation'

export interface SearchFilters {
  muscle: Muscle | null
  equipment: Equipment | null
  mechanic: Mechanic | null
}

export interface ChipOptions {
  equipment: Equipment[]
  mechanic: Mechanic[]
}

export const NO_FILTERS: SearchFilters = { muscle: null, equipment: null, mechanic: null }

/** Query words of at least this length may have one typo. */
export const ONE_TYPO_MIN_LENGTH = 4
/** Query words of at least this length may have two typos. */
export const TWO_TYPO_MIN_LENGTH = 7
/** How many "Did you mean" suggestions to offer. */
export const CLOSE_MATCH_LIMIT = 5

/** Gym shorthand: each entry lists alternative phrases; every word of one phrase must match. */
export const SHORTHAND: Readonly<Record<string, readonly (readonly string[])[]>> = {
  db: [['dumbbell']],
  bb: [['barbell']],
  kb: [['kettlebell']],
  ez: [['ez']],
  bw: [['bodyweight']],
  ohp: [
    ['overhead', 'press'],
    ['shoulder', 'press'],
    ['military', 'press'],
  ],
  rdl: [['romanian', 'deadlift']],
  sldl: [['stiff', 'deadlift']],
}

/**
 * Catalogue ids of the standard lifts. Among name matches they rank just below what you have
 * logged, so "bench" finds the barbell bench press before Bench Dips.
 */
export const STAPLE_LIFTS: readonly string[] = [
  'Barbell_Bench_Press_-_Medium_Grip',
  'Dumbbell_Bench_Press',
  'Incline_Dumbbell_Press',
  'Barbell_Squat',
  'Leg_Press',
  'Barbell_Deadlift',
  'Romanian_Deadlift',
  'Barbell_Hip_Thrust',
  'Standing_Military_Press',
  'Bent_Over_Barbell_Row',
  'Pullups',
  'Chin-Up',
  'Wide-Grip_Lat_Pulldown',
]

const MECHANICS: readonly Mechanic[] = ['compound', 'isolation']

/** Lowercase, accent-free words. */
export function normalize(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
}

function stem(word: string): string {
  if (word.length <= 3 || !word.endsWith('s') || word.endsWith('ss')) return word
  return /(ss|x|ch|sh)es$/.test(word) ? word.slice(0, -2) : word.slice(0, -1)
}

/** Optimal-string-alignment Damerau-Levenshtein distance, capped at max + 1. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prevPrev: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let value = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, (prevPrev[j - 2] ?? 0) + 1)
      }
      row.push(value)
      rowMin = Math.min(rowMin, value)
    }
    if (rowMin > max) return max + 1
    prevPrev = prev
    prev = row
  }
  return Math.min(prev[b.length] ?? 0, max + 1)
}

function typoBudget(word: string): number {
  if (word.length >= TWO_TYPO_MIN_LENGTH) return 2
  return word.length >= ONE_TYPO_MIN_LENGTH ? 1 : 0
}

/** The fewest edits for a query word to match one name word (a literal prefix costs 0), or null. */
function wordCost(queryWord: string, nameWords: readonly string[], budget: number): number | null {
  let best: number | null = null
  for (const nameWord of nameWords) {
    const cost = nameWord.startsWith(queryWord) ? 0 : editDistance(queryWord, nameWord, budget)
    if (cost <= budget && (best === null || cost < best)) best = cost
  }
  return best
}

/** Total edits for every query word to match a name word, or null when one cannot. */
function matchCost(
  queryWords: readonly string[],
  nameWords: string[],
  widen: number,
): number | null {
  let total = 0
  for (const queryWord of queryWords) {
    const phrases = SHORTHAND[queryWord]
    let cost: number | null
    if (phrases !== undefined) {
      cost = phrases.some((phrase) => phrase.every((word) => wordCost(word, nameWords, 0) === 0))
        ? 0
        : null
    } else {
      const word = stem(queryWord)
      cost = wordCost(word, nameWords, typoBudget(word) + widen)
    }
    if (cost === null) return null
    total += cost
  }
  return total
}

function narrow(list: readonly Exercise[], keep: (exercise: Exercise) => boolean): Exercise[] {
  const kept = list.filter(keep)
  return kept.length > 0 ? kept : [...list]
}

/** Muscle filters strictly; an equipment or mechanic that would empty the list is ignored. */
function applyFilters(list: readonly Exercise[], filters: SearchFilters): Exercise[] {
  const { muscle, equipment, mechanic } = filters
  let result = muscle === null ? [...list] : list.filter((e) => e.primary.includes(muscle))
  if (equipment !== null) result = narrow(result, (e) => e.equipment === equipment)
  if (mechanic !== null) result = narrow(result, (e) => e.mechanic === mechanic)
  return result
}

interface Candidate {
  exercise: Exercise
  own: boolean
  key: string
  cost: number
  /** Lower ranks first: 0 logged by you, then staple lifts in list order, then the rest. */
  favour: number
}

function candidates(
  own: readonly Exercise[],
  catalogue: readonly Exercise[],
  favour: (id: string) => number = () => 0,
): Candidate[] {
  return [
    ...own.map((exercise) => ({ exercise, own: true })),
    ...catalogue.map((exercise) => ({ exercise, own: false })),
  ].map((c) => ({
    ...c,
    key: normalize(c.exercise.name).join(' '),
    cost: 0,
    favour: favour(c.exercise.id),
  }))
}

function rank(list: Candidate[], query: string): Exercise[] {
  const tier = (c: Candidate) => (c.key === query ? 0 : c.key.startsWith(query) ? 1 : 2)
  const exact = (c: Candidate) => Number(c.key !== query)
  // An exact name wins, then what you have logged, then staple lifts, then prefix and length.
  const byText = (a: Candidate, b: Candidate) =>
    query === ''
      ? 0
      : exact(a) - exact(b) ||
        a.favour - b.favour ||
        tier(a) - tier(b) ||
        a.key.length - b.key.length
  return list
    .sort(
      (a, b) =>
        Number(b.own) - Number(a.own) ||
        a.cost - b.cost ||
        byText(a, b) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    )
    .map((c) => c.exercise)
}

/** Stemmed name words, plus each adjacent pair run together ("bench press" also gives "benchpress"). */
function nameWords(name: string): string[] {
  const words = normalize(name)
  const joined = words.slice(1).map((word, i) => `${words[i]}${word}`)
  return [...words, ...joined].map(stem)
}

function scored(pool: Candidate[], queryWords: string[], widen: number): Candidate[] {
  const hits: Candidate[] = []
  for (const candidate of pool) {
    const cost = matchCost(queryWords, nameWords(candidate.exercise.name), widen)
    if (cost !== null) hits.push({ ...candidate, cost })
  }
  return hits
}

/**
 * Own exercises first, then the catalogue. Literal hits (including shorthand and plurals) win; typo
 * hits show only when there is no literal hit. Ranked by exact name, then exercises in `used` (ones
 * you have logged), then staple lifts, then name prefix, length and name.
 */
export function searchExercises(
  query: string,
  own: readonly Exercise[],
  filters: SearchFilters = NO_FILTERS,
  catalogue: readonly Exercise[] = CATALOGUE,
  used: ReadonlySet<string> = new Set(),
): Exercise[] {
  const allowed = new Set(applyFilters([...own, ...catalogue], filters))
  const favour = (id: string) => {
    if (used.has(id)) return 0
    const staple = STAPLE_LIFTS.indexOf(id)
    return staple === -1 ? STAPLE_LIFTS.length + 1 : staple + 1
  }
  const pool = candidates(own, catalogue, favour).filter((c) => allowed.has(c.exercise))
  const queryWords = normalize(query)
  if (queryWords.length === 0) return rank(pool, '')
  const hits = scored(pool, queryWords, 0)
  const literal = hits.filter((c) => c.cost === 0)
  // Typo hits are ranked by name, not by edit count, once literal hits are ruled out.
  const shown = (literal.length > 0 ? literal : hits).map((c) => ({ ...c, cost: 0 }))
  return rank(shown, queryWords.join(' '))
}

/** "Did you mean": the search typo rule widened by one edit, closest first. */
export function closeMatches(
  query: string,
  all: readonly Exercise[],
  limit: number = CLOSE_MATCH_LIMIT,
): Exercise[] {
  const queryWords = normalize(query)
  if (queryWords.length === 0) return []
  return rank(scored(candidates([], all), queryWords, 1), queryWords.join(' ')).slice(0, limit)
}

/** Equipment and mechanic chips: only values present in what is left, and only when 2 or more. */
export function chipOptions(list: readonly Exercise[], filters: SearchFilters): ChipOptions {
  const byMuscle = applyFilters(list, { ...filters, equipment: null, mechanic: null })
  const equipment = EQUIPMENT.filter((value) => byMuscle.some((e) => e.equipment === value))
  const remaining = applyFilters(list, { ...filters, mechanic: null })
  const mechanic = MECHANICS.filter((value) => remaining.some((e) => e.mechanic === value))
  return {
    equipment: equipment.length > 1 ? equipment : [],
    mechanic: mechanic.length > 1 ? mechanic : [],
  }
}
