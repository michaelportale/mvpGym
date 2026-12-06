import { describe, expect, it } from 'vitest'
import { chartGeometry, chartSummary } from './chart-model.ts'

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
