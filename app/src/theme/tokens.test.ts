import { describe, expect, it } from 'vitest'
import {
  colors,
  contrastRatio,
  durations,
  MAX_FONT_SCALE,
  scaledFontSize,
  textStyles,
} from './tokens.ts'

describe('contrastRatio', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5)
    expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2)
  })

  it('rejects anything but six-digit hex', () => {
    expect(() => contrastRatio('rgb(0,0,0)', '#FFFFFF')).toThrow(RangeError)
  })
})

describe('colour tokens', () => {
  const accents = [colors.accent, colors.accentDone, colors.accentRest]
  const surfaces = [colors.background, colors.surface, colors.surfaceRaised]

  it('accent contrast against surface meets 4.5:1 for text and 3:1 for marks', () => {
    for (const accent of accents)
      for (const surface of surfaces) {
        expect(contrastRatio(accent, surface)).toBeGreaterThanOrEqual(4.5)
      }
    // Marks (done ticks, progress) sit on the same surfaces; text on an accent fill reads too.
    expect(contrastRatio(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(colors.accentRest, colors.surfaceRaised)).toBeGreaterThanOrEqual(3)
  })

  it('text levels and danger read on every surface', () => {
    for (const surface of surfaces) {
      expect(contrastRatio(colors.text, surface)).toBeGreaterThanOrEqual(7)
      expect(contrastRatio(colors.textSecondary, surface)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(colors.danger, surface)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio(colors.onAccent, colors.danger)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('type scale', () => {
  it('primary button text never smaller than secondary at max multiplier', () => {
    const primary = scaledFontSize(textStyles.button, MAX_FONT_SCALE)
    for (const secondary of [textStyles.body, textStyles.secondary, textStyles.caption]) {
      expect(primary).toBeGreaterThanOrEqual(scaledFontSize(secondary, MAX_FONT_SCALE))
    }
  })

  it('follows the system text size and caps it at each style’s multiplier', () => {
    expect(scaledFontSize(textStyles.body, 1)).toBe(textStyles.body.fontSize)
    expect(scaledFontSize(textStyles.body, 0.8)).toBeCloseTo(textStyles.body.fontSize * 0.8)
    expect(scaledFontSize(textStyles.caption, 10)).toBe(
      textStyles.caption.fontSize * textStyles.caption.maxScale,
    )
  })

  it('numbers use tabular figures', () => {
    expect(textStyles.number.fontVariant).toEqual(['tabular-nums'])
    expect(textStyles.display.fontVariant).toEqual(['tabular-nums'])
  })
})

describe('motion', () => {
  it('reduce motion maps every transition to instant', () => {
    const full = durations(false)
    const reduced = durations(true)
    expect(Object.keys(reduced)).toEqual(Object.keys(full))
    for (const ms of Object.values(full)) expect(ms).toBeGreaterThan(0)
    for (const ms of Object.values(reduced)) expect(ms).toBe(0)
  })
})
