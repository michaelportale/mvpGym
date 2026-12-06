import { describe, expect, it } from 'vitest'
import { chartGeometry, chartSummary, trendGeometry } from './chart-model.ts'

// Chart coordinates, not layout sizes.
const [W, H] = [200, 100]
const box = { width: W, height: H, pad: 10 }
const p = (value: number, pr = false) => ({ value, pr })

describe('chart model', () => {
  it('points spread across the width with the highest value at the top', () => {
    const g = chartGeometry([p(100), p(120, true), p(110)], box)
    expect(g?.dots).toEqual([
      { x: 10, y: 90, pr: false },
      { x: 100, y: 10, pr: true },
      { x: 190, y: 50, pr: false },
    ])
    expect(g?.path).toBe('M10 90L100 10L190 50')
    expect(g).toMatchObject({ min: 100, max: 120 })
  })

  it('a single point sits in the middle and a flat series sits mid-height', () => {
    expect(chartGeometry([p(80)], box)?.dots).toEqual([{ x: 100, y: 50, pr: false }])
    expect(chartGeometry([p(5), p(5)], box)?.dots.map((d) => d.y)).toEqual([50, 50])
    expect(chartGeometry([], box)).toBeNull()
  })

  it('summary reads the span, first, last and best for VoiceOver', () => {
    const points = [
      { value: 100, date: '1 Nov 2026', pr: false },
      { value: 120, date: '8 Nov 2026', pr: true },
      { value: 110, date: '15 Nov 2026', pr: false },
    ]
    expect(chartSummary('Top set', points, (v) => `${v} kg`)).toBe(
      'Top set chart, 3 sessions: 100 kg on 1 Nov 2026 to 110 kg on 15 Nov 2026. Best 120 kg on 8 Nov 2026.',
    )
    expect(chartSummary('Top set', [points[0] as (typeof points)[0]], (v) => `${v} kg`)).toBe(
      'Top set chart, 1 session: 100 kg on 1 Nov 2026.',
    )
  })
})

describe('dated trend chart model (Progress body weight)', () => {
  const d = (day: string, value: number) => ({ day, value })

  it('chart model handles no points, one point and a flat series', () => {
    expect(trendGeometry({ dots: [], line: [], goal: null }, box)).toBeNull()

    const one = trendGeometry({ dots: [d('2026-12-01', 80)], line: [], goal: null }, box)
    expect(one).toEqual({ dots: [{ x: 100, y: 50 }], line: null, goalY: null, min: 80, max: 80 })

    const flat = trendGeometry(
      {
        dots: [d('2026-12-01', 80), d('2026-12-03', 80), d('2026-12-05', 80)],
        line: [d('2026-12-01', 80), d('2026-12-03', 80), d('2026-12-05', 80)],
        goal: null,
      },
      box,
    )
    expect(flat?.dots.map((dot) => dot.y)).toEqual([50, 50, 50])
    expect(flat?.line).toBe('M10 50L100 50L190 50')
    for (const n of [flat?.min, flat?.max, ...(flat?.dots ?? []).flatMap((p) => [p.x, p.y])])
      expect(Number.isFinite(n)).toBe(true)
  })

  it('places points by date, not by index, and draws the line over the dots', () => {
    const g = trendGeometry(
      {
        dots: [d('2026-12-01', 82), d('2026-12-02', 80), d('2026-12-11', 81)],
        line: [d('2026-12-01', 82), d('2026-12-02', 81), d('2026-12-11', 81)],
        goal: null,
      },
      box,
    )
    expect(g?.dots.map((dot) => dot.x)).toEqual([10, 28, 190])
    expect(g?.dots.map((dot) => dot.y)).toEqual([10, 90, 50])
    expect(g?.line).toBe('M10 10L28 50L190 50')
  })

  it('a goal widens the scale so its line is always on the chart', () => {
    const g = trendGeometry(
      { dots: [d('2026-12-01', 80), d('2026-12-05', 82)], line: [], goal: 78 },
      box,
    )
    expect(g).toMatchObject({ min: 78, max: 82, goalY: 90, line: null })
    expect(g?.dots.map((dot) => dot.y)).toEqual([50, 10])
  })
})
