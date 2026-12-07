import { describe, expect, it } from 'vitest'
import { type CardSharePorts, shareCard } from './card-share.ts'

function fakePorts(capture: () => Promise<string>): CardSharePorts & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    capture,
    shareImage: async (uri) => {
      calls.push(`image ${uri}`)
    },
    shareText: async (text) => {
      calls.push(`text ${text}`)
    },
    release: (uri) => {
      calls.push(`release ${uri}`)
    },
  }
}

describe('sharing the friend card', () => {
  it('shares the captured picture, then deletes the temporary file', async () => {
    const ports = fakePorts(async () => 'file:///tmp/card.png')
    expect(await shareCard(ports, 'My card')).toBe('image')
    expect(ports.calls).toEqual(['image file:///tmp/card.png', 'release file:///tmp/card.png'])
  })

  it('falls back to the text card when the capture fails', async () => {
    const ports = fakePorts(() => Promise.reject(new Error('view not mounted')))
    expect(await shareCard(ports, 'My card')).toBe('text')
    expect(ports.calls).toEqual(['text My card'])
  })

  it('falls back to the text card when the picture share fails, and still deletes the picture', async () => {
    const ports = fakePorts(async () => 'file:///tmp/card.png')
    ports.shareImage = () => Promise.reject(new Error('share sheet failed'))
    expect(await shareCard(ports, 'My card')).toBe('text')
    expect(ports.calls).toEqual(['text My card', 'release file:///tmp/card.png'])
  })

  it('a failing release never hides a share that worked', async () => {
    const ports = fakePorts(async () => 'file:///tmp/card.png')
    ports.release = () => {
      throw new Error('already gone')
    }
    expect(await shareCard(ports, 'My card')).toBe('image')
  })
})
