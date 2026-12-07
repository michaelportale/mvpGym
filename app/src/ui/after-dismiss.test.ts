import { describe, expect, it } from 'vitest'
import { createAfterDismiss } from './after-dismiss.ts'

describe('after dismiss', () => {
  it('runs the remembered action once the sheet has closed, and only once', () => {
    const after = createAfterDismiss()
    const runs: string[] = []
    after.later(() => runs.push('push'))
    expect(runs).toEqual([])
    after.dismissed()
    after.dismissed()
    expect(runs).toEqual(['push'])
  })

  it('a later call replaces the earlier action, and a plain close runs nothing', () => {
    const after = createAfterDismiss()
    const runs: string[] = []
    after.dismissed()
    after.later(() => runs.push('first'))
    after.later(() => runs.push('second'))
    after.dismissed()
    expect(runs).toEqual(['second'])
  })
})
