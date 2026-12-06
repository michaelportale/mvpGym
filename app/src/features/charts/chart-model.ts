// A small line chart's geometry and its VoiceOver summary, shared by Exercises and Progress.
// Pure: the SVG component draws what this returns.

export interface ChartBox {
  width: number
  height: number
  /** Inset on every side so end dots are not clipped. */
  pad: number
}

export interface ChartGeometry {
  /** SVG path data through every point, oldest first. */
  path: string
  dots: { x: number; y: number; pr: boolean }[]
  min: number
  max: number
}

const round = (n: number) => Math.round(n * 10) / 10

/** Oldest first, left to right; higher values are higher up. Null with no points. */
export function chartGeometry(
  points: readonly { value: number; pr: boolean }[],
  box: ChartBox,
): ChartGeometry | null {
  if (points.length === 0) return null
  const values = points.map((point) => point.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const innerW = box.width - 2 * box.pad
  const innerH = box.height - 2 * box.pad
  const dots = points.map((point, i) => ({
    x: round(points.length === 1 ? box.width / 2 : box.pad + (innerW * i) / (points.length - 1)),
    y: round(
      max === min ? box.height / 2 : box.pad + innerH * (1 - (point.value - min) / (max - min)),
    ),
    pr: point.pr,
  }))
  const path = dots.map((dot, i) => `${i === 0 ? 'M' : 'L'}${dot.x} ${dot.y}`).join('')
  return { path, dots, min, max }
}

/** "Top set chart, 3 sessions: 100 kg on 1 Nov to 110 kg on 15 Nov. Best 120 kg on 8 Nov." */
export function chartSummary(
  title: string,
  points: readonly { value: number; date: string; pr: boolean }[],
  format: (value: number) => string,
): string {
  const first = points[0]
  const last = points.at(-1)
  if (first === undefined || last === undefined) return `${title} chart, no sessions.`
  const count = `${points.length} ${points.length === 1 ? 'session' : 'sessions'}`
  if (points.length === 1)
    return `${title} chart, ${count}: ${format(first.value)} on ${first.date}.`
  const best = points.find((point) => point.pr)
  const bestText = best === undefined ? '' : ` Best ${format(best.value)} on ${best.date}.`
  return `${title} chart, ${count}: ${format(first.value)} on ${first.date} to ${format(last.value)} on ${last.date}.${bestText}`
}
