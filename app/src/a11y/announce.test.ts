import { describe, expect, it } from 'vitest'
import { createAnnouncer } from './announce.ts'

describe('announcer', () => {
  it('speaks state changes the user did not see', () => {
    const said: string[] = []
    const announcer = createAnnouncer((text) => said.push(text))
    announcer.say('Set saved')
    expect(said).toEqual(['Set saved'])
  })

  it('a failure message is announced once and cleared when a later save succeeds', () => {
    const said: string[] = []
    const announcer = createAnnouncer((text) => said.push(text))
    announcer.failure('Save failed')
    announcer.failure('Save failed')
    expect(said).toEqual(['Save failed'])
    announcer.success('Set saved')
    announcer.failure('Save failed')
    expect(said).toEqual(['Save failed', 'Set saved', 'Save failed'])
  })

  it('a platform that cannot speak never throws', () => {
    const announcer = createAnnouncer(() => {
      throw new Error('no screen reader bridge')
    })
    expect(() => announcer.say('Set saved')).not.toThrow()
  })
})
