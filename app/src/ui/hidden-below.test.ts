import { describe, expect, it } from 'vitest'
import { spacing } from '../theme/tokens.ts'
import { hiddenBelow } from './hidden-below.ts'

const box = (top: number, height: number) => ({ top, height })

describe('hiddenBelow', () => {
  const list = box(100, 200)

  it('is how far a field reaches past the end of its list, and some room', () => {
    expect(hiddenBelow(box(290, 44), list)).toBe(34 + spacing.lg)
  })

  it('is nothing for a field in view, or one above the list', () => {
    expect(hiddenBelow(box(120, 44), list)).toBe(0)
    expect(hiddenBelow(box(20, 44), list)).toBe(0)
  })
})
