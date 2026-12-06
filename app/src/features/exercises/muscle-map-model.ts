// The muscle map (plan-and-exercises §12): an own-drawn front and back figure with a region for each
// of the 17 muscles. Simple rounded shapes, drawn fresh for gym-next; nothing traced or copied.
// Geometry is in a 200 × 210 viewBox: the front figure centred at x 50, the back at x 150.
import type { Exercise, Muscle } from '@gym-next/core'
import { words } from '../plan/custom-exercise-model.ts'

export const MAP_VIEWBOX = '0 0 200 210'
const FRONT = 50
const BACK = 150

export type Shape =
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; r: number }

export interface Region {
  muscle: Muscle
  view: 'front' | 'back'
  shape: Shape
}

const ellipse = (cx: number, cy: number, rx: number, ry: number): Shape => ({
  kind: 'ellipse',
  cx,
  cy,
  rx,
  ry,
})
const rect = (x: number, y: number, width: number, height: number, r: number): Shape => ({
  kind: 'rect',
  x,
  y,
  width,
  height,
  r,
})

/** A left-right pair of ellipses `dx` either side of the figure's centre line `c`. */
const pair = (c: number, dx: number, cy: number, rx: number, ry: number) => [
  ellipse(c - dx, cy, rx, ry),
  ellipse(c + dx, cy, rx, ry),
]

/** The plain silhouette of one figure centred on `c`. */
function silhouette(c: number): Shape[] {
  return [
    ellipse(c, 13, 8, 10),
    rect(c - 4, 21, 8, 9, 3),
    rect(c - 17, 29, 34, 64, 9),
    rect(c - 27, 31, 9, 37, 4),
    rect(c + 18, 31, 9, 37, 4),
    rect(c - 29, 67, 9, 36, 4),
    rect(c + 20, 67, 9, 36, 4),
    rect(c - 15, 86, 30, 18, 7),
    rect(c - 15, 100, 13, 50, 6),
    rect(c + 2, 100, 13, 50, 6),
    rect(c - 13, 149, 10, 46, 5),
    rect(c + 3, 149, 10, 46, 5),
  ]
}

export const BODY_SHAPES: readonly Shape[] = [...silhouette(FRONT), ...silhouette(BACK)]

const front = (muscle: Muscle, shapes: Shape[]): Region[] =>
  shapes.map((shape) => ({ muscle, view: 'front', shape }))
const back = (muscle: Muscle, shapes: Shape[]): Region[] =>
  shapes.map((shape) => ({ muscle, view: 'back', shape }))

export const MUSCLE_REGIONS: readonly Region[] = [
  ...front('neck', [ellipse(FRONT, 25, 3.5, 3)]),
  ...front('traps', pair(FRONT, 9, 30.5, 5.5, 2.5)),
  ...front('shoulders', pair(FRONT, 21, 35, 5, 5)),
  ...front('chest', pair(FRONT, 8, 42, 7.5, 6)),
  ...front('biceps', pair(FRONT, 22.5, 50, 3.5, 10)),
  ...front('forearms', pair(FRONT, 24.5, 82, 3.5, 12)),
  ...front('abs', [rect(FRONT - 6, 52, 12, 34, 4)]),
  ...front('abductors', pair(FRONT, 13, 96, 2.5, 7)),
  ...front('adductors', pair(FRONT, 4, 113, 2.5, 10)),
  ...front('quads', pair(FRONT, 9.5, 124, 4.5, 18)),
  ...back('neck', [ellipse(BACK, 25, 3.5, 3)]),
  ...back('traps', [ellipse(BACK, 35, 10, 6)]),
  ...back('shoulders', pair(BACK, 21, 35, 5, 5)),
  ...back('middle_back', [ellipse(BACK, 52, 4, 8)]),
  ...back('lats', pair(BACK, 11, 56, 5.5, 12)),
  ...back('lower_back', [ellipse(BACK, 78, 7, 6)]),
  ...back('triceps', pair(BACK, 22.5, 50, 3.5, 10)),
  ...back('forearms', pair(BACK, 24.5, 82, 3.5, 12)),
  ...back('glutes', pair(BACK, 7, 97, 6.5, 7)),
  ...back('hamstrings', pair(BACK, 8.5, 124, 5, 17)),
  ...back('calves', pair(BACK, 8, 165, 4, 11)),
]

export type Shade = 'primary' | 'secondary'

/** Each worked muscle's shade; a muscle listed as both is primary. */
export function muscleShades(
  exercise: Pick<Exercise, 'primary' | 'secondary'>,
): Map<Muscle, Shade> {
  const shades = new Map<Muscle, Shade>()
  for (const muscle of exercise.secondary) shades.set(muscle, 'secondary')
  for (const muscle of exercise.primary) shades.set(muscle, 'primary')
  return shades
}

function list(muscles: readonly Muscle[]): string {
  const names = muscles.map((muscle) => words(muscle).toLowerCase())
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The map is an image to VoiceOver; this sentence is its label. */
export function muscleMapSummary(exercise: Pick<Exercise, 'primary' | 'secondary'>): string {
  const also = exercise.secondary.filter((muscle) => !exercise.primary.includes(muscle))
  const main = `Body diagram: works ${list(exercise.primary)}`
  return also.length === 0 ? `${main}.` : `${main}; also ${list(also)}.`
}

/** A shade at or above this share of the most-worked muscle is named as "most work". */
const MOST_WORK = 0.75

/** The muscle-load map's VoiceOver label, from core's 0..1 shades (§8). */
export function loadMapSummary(shades: Partial<Record<Muscle, number>>): string {
  const worked = (Object.entries(shades) as [Muscle, number][])
    .filter(([, shade]) => shade > 0)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
  if (worked.length === 0) return 'Body diagram of the last 7 days: nothing counted yet.'
  const most = worked.filter(([, shade]) => shade >= MOST_WORK).map(([m]) => m)
  const also = worked.filter(([, shade]) => shade < MOST_WORK).map(([m]) => m)
  const main = `Body diagram of the last 7 days: most work on ${list(most)}`
  return also.length === 0 ? `${main}.` : `${main}; also ${list(also)}.`
}
