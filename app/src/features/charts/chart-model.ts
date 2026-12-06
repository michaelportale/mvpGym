// A small line chart's geometry and its VoiceOver summary, shared by Exercises and Progress.
// Pure: the SVG component draws what this returns.
import { dayIndex } from '@gym-next/core'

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

export interface DayValue {
  /** A local date, YYYY-MM-DD. */
  day: string
  value: number
}

export interface TrendGeometry {
  /** One dot per reading, placed by date. */
  dots: { x: number; y: number }[]
  /** SVG path data for the trend line; null with fewer than two line points. */
  line: string | null
  /** The goal's height, or null without a goal. */
  goalY: number | null
  min: number
  max: number
}

/**
 * Dated readings (dots) under a trend line, left to right by date, with an optional goal level.
 * The scale covers dots, line and goal so each is on the chart. Null with no dots.
 */
export function trendGeometry(
  input: { dots: readonly DayValue[]; line: readonly DayValue[]; goal: number | null },
  box: ChartBox,
): TrendGeometry | null {
  if (input.dots.length === 0) return null
  const all = [...input.dots, ...input.line]
  const days = all.map((point) => dayIndex(point.day) ?? 0)
  const values = [...all.map((point) => point.value), ...(input.goal === null ? [] : [input.goal])]
  const first = Math.min(...days)
  const last = Math.max(...days)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const innerW = box.width - 2 * box.pad
  const innerH = box.height - 2 * box.pad
  const x = (day: string) =>
    round(
      last === first
        ? box.width / 2
        : box.pad + (innerW * ((dayIndex(day) ?? first) - first)) / (last - first),
    )
  const y = (value: number) =>
    round(max === min ? box.height / 2 : box.pad + innerH * (1 - (value - min) / (max - min)))
  const line =
    input.line.length < 2
      ? null
      : input.line.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.day)} ${y(p.value)}`).join('')
  return {
    dots: input.dots.map((p) => ({ x: x(p.day), y: y(p.value) })),
    line,
    goalY: input.goal === null ? null : y(input.goal),
    min,
    max,
  }
}
