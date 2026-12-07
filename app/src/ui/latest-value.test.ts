import { describe, expect, it } from 'vitest'
import { createLatestValue } from './latest-value.ts'

describe('latest value (form state a save reads)', () => {
  it('reads every keystroke at once, before any re-render', () => {
    const renders: string[] = []
    const field = createLatestValue('', (v) => renders.push(v))
    // Fast typing: three changes arrive before React renders once.
    for (const text of ['8', '80', '80.5']) field.set(text)
    // A save handler from the first render still sees the last text, not '8'.
    expect(field.get()).toBe('80.5')
    expect(renders).toEqual(['8', '80', '80.5'])
  })

  it('an updater builds on the latest value, not the rendered one', () => {
    const field = createLatestValue({ name: '', maker: '' }, () => {})
    field.set((d) => ({ ...d, name: 'Rack' }))
    field.set((d) => ({ ...d, maker: 'Rogue' }))
    expect(field.get()).toEqual({ name: 'Rack', maker: 'Rogue' })
  })

  it('a function value is stored through an updater', () => {
    const fn = () => 1
    const field = createLatestValue<(() => number) | null>(null, () => {})
    field.set(() => fn)
    expect(field.get()).toBe(fn)
  })
})
