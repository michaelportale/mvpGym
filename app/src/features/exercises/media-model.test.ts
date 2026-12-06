import type { Exercise } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { loadMedia, mediaFrames, mediaInit, mediaReduce, mediaVisible } from './media-model.ts'

const catalogue = {
  id: 'Alternate_Hammer_Curl',
  source: 'catalogue',
  images: ['Alternate_Hammer_Curl/0.jpg', 'Alternate_Hammer_Curl/1.jpg'],
} as Exercise
const custom = { id: 'x', source: 'custom', images: [] as string[] } as Exercise

const stillsFrom = (uris: Record<string, string | null>) => ({
  uri: async (id: string, frame: number) => uris[`${id}/${frame}`] ?? null,
})

describe('exercise media', () => {
  it('media block absent for customs and on load failure', async () => {
    expect(mediaFrames(custom)).toEqual([])
    const none = mediaInit(custom, false)
    expect(mediaVisible(none)).toBe(false)
    expect(await loadMedia(stillsFrom({}), custom)).toBeNull()

    const loading = mediaInit(catalogue, false)
    expect(mediaVisible(loading)).toBe(false) // takes no space until loaded
    expect(mediaVisible(mediaReduce(loading, { type: 'failed' }))).toBe(false)
    const ready = mediaReduce(loading, { type: 'loaded', uris: ['a', 'b'] })
    expect(mediaVisible(ready)).toBe(true)
    expect(mediaVisible(mediaReduce(ready, { type: 'failed' }))).toBe(false)
  })

  it('loadMedia gives every frame or nothing', async () => {
    const both = { 'Alternate_Hammer_Curl/0': 'f0', 'Alternate_Hammer_Curl/1': 'f1' }
    expect(await loadMedia(stillsFrom(both), catalogue)).toEqual(['f0', 'f1'])
    expect(await loadMedia(stillsFrom({ 'Alternate_Hammer_Curl/0': 'f0' }), catalogue)).toBeNull()
    const throwing = { uri: async () => Promise.reject(new Error('disk')) }
    expect(await loadMedia(throwing, catalogue)).toBeNull()
  })

  it('reduce motion shows frame 0 and tap toggles', () => {
    let state = mediaReduce(mediaInit(catalogue, true), { type: 'loaded', uris: ['a', 'b'] })
    expect(state.frame).toBe(0)
    expect(state.animating).toBe(false)
    state = mediaReduce(state, { type: 'tick' })
    expect(state.frame).toBe(0)
    state = mediaReduce(state, { type: 'tap' })
    expect(state.frame).toBe(1)
    state = mediaReduce(state, { type: 'tap' })
    expect(state.frame).toBe(0)
  })

  it('frames alternate on each tick while animating; turning on reduce motion rests on frame 0', () => {
    let state = mediaReduce(mediaInit(catalogue, false), { type: 'loaded', uris: ['a', 'b'] })
    expect(state.animating).toBe(true)
    state = mediaReduce(state, { type: 'tick' })
    expect(state.frame).toBe(1)
    state = mediaReduce(state, { type: 'tap' })
    expect(state.frame).toBe(1)
    state = mediaReduce(state, { type: 'tick' })
    expect(state.frame).toBe(0)
    state = mediaReduce(mediaReduce(state, { type: 'tick' }), { type: 'motion', reduce: true })
    expect(state).toMatchObject({ frame: 0, animating: false })
  })
})
