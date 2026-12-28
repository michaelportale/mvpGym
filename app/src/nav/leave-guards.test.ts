import { describe, expect, it, vi } from 'vitest'
import { createLeaveGuards } from './leave-guards.ts'

describe('leave guards', () => {
  it('a stack nobody holds is left at once', () => {
    const go = vi.fn()
    createLeaveGuards().leave('plan', go)
    expect(go).toHaveBeenCalledOnce()
  })

  it('a held stack asks first, and only its own', () => {
    const guards = createLeaveGuards()
    const ask = vi.fn()
    const go = vi.fn()
    guards.hold('plan', ask)
    guards.leave('plan', go)
    expect(ask).toHaveBeenCalledWith(go)
    expect(go).not.toHaveBeenCalled()
    guards.leave('today', go)
    expect(go).toHaveBeenCalledOnce()
  })

  it('letting go frees the stack, but never drops a later hold', () => {
    const guards = createLeaveGuards()
    const go = vi.fn()
    const letGo = guards.hold('plan', vi.fn())
    const later = vi.fn()
    const letGoLater = guards.hold('plan', later)
    letGo()
    guards.leave('plan', go)
    expect(later).toHaveBeenCalledOnce()
    letGoLater()
    guards.leave('plan', go)
    expect(go).toHaveBeenCalledOnce()
  })
})
