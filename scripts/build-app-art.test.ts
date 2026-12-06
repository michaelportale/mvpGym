import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { drawMark, encodePng, readPalette } from './build-app-art.ts'

const PALETTE = readPalette(`
  background: '#0D0F12',
  surfaceRaised: '#1D2126',
  text: '#EDF0F3',
  accent: '#8ECDF5',
  accentRest: '#6FB4E3',
`)

describe('app art', () => {
  it('reads the colour tokens from the theme source', () => {
    expect(PALETTE.accent).toEqual([0x8e, 0xcd, 0xf5])
    expect(Object.keys(PALETTE)).toHaveLength(5)
  })

  it('the icon is opaque RGB on the graphite ground with the icy ring and a light barbell', () => {
    const art = drawMark(PALETTE, 64, true)
    expect(art.channels).toBe(3)
    const px = (x: number, y: number) => [
      ...art.pixels.subarray((y * 64 + x) * 3, (y * 64 + x) * 3 + 3),
    ]
    expect(px(0, 63)).toEqual([13, 15, 18]) // corner: the dark end of the ground
    expect(px(32, 32)).toEqual(PALETTE.text) // centre: the bar
    // Left of centre on the ring (nine o'clock): between the two blues.
    const [r, g, b] = px(Math.round(64 * (0.5 - 0.29)), 32)
    expect(b).toBeGreaterThan(r ?? 0)
    expect(g).toBeGreaterThan(150)
    // The gap at one o'clock shows the ground.
    const gap = px(
      Math.round(64 * (0.5 + 0.29 * Math.cos(-Math.PI / 3))),
      Math.round(64 * (0.5 + 0.29 * Math.sin(-Math.PI / 3))),
    )
    expect(Math.max(...gap)).toBeLessThan(40)
  })

  it('the launch mark leaves the ground clear', () => {
    const art = drawMark(PALETTE, 32, false)
    expect(art.channels).toBe(4)
    expect(art.pixels[3]).toBe(0) // corner alpha
    expect(art.pixels[(16 * 32 + 19) * 4 + 3]).toBe(255) // a plate
  })

  it('encodes a valid PNG whose data inflates back to the pixels', () => {
    const art = drawMark(PALETTE, 16, true)
    const png = encodePng(art)
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR')
    expect(png.readUInt32BE(16)).toBe(16)
    expect(png[25]).toBe(2) // colour type RGB
    const idatLength = png.readUInt32BE(33)
    expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT')
    const raw = inflateSync(png.subarray(41, 41 + idatLength))
    expect(raw.length).toBe((16 * 3 + 1) * 16)
    expect([...raw.subarray(1, 4)]).toEqual([...art.pixels.subarray(0, 3)])
  })
})
