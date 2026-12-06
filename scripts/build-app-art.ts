// Draws the mvpGym app icon and launch mark from geometry, with the app's own colour tokens, and
// writes them as PNGs (no image tools or dependencies). Run: npm run app-art. Output is committed.
//
// The mark: a progress ring left open at the top right, around a barbell. Graphite ground, icy blue
// ring, quiet light barbell; nothing else.
import { readFileSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

type Rgb = [number, number, number]

const TOKENS = new URL('../app/src/theme/tokens.ts', import.meta.url)
const ICON = new URL('../app/assets/icon.png', import.meta.url)
const SPLASH = new URL('../app/assets/splash-icon.png', import.meta.url)

/** `#rrggbb` colour tokens from the app's theme, so the art never drifts from the app. */
export function readPalette(source: string): Record<string, Rgb> {
  const palette: Record<string, Rgb> = {}
  for (const [, name, hex] of source.matchAll(/(\w+): '#([0-9a-fA-F]{6})'/g)) {
    if (name === undefined || hex === undefined) continue
    palette[name] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb
  }
  return palette
}

function need(palette: Record<string, Rgb>, name: string): Rgb {
  const colour = palette[name]
  if (colour === undefined) throw new RangeError(`no colour token ${name}`)
  return colour
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/** Signed distance to a rounded rectangle centred at (cx, cy). */
function roundRect(x: number, y: number, cx: number, cy: number, w: number, h: number, r: number) {
  const qx = Math.abs(x - cx) - w / 2 + r
  const qy = Math.abs(y - cy) - h / 2 + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

const TAU = Math.PI * 2
// The ring: centred, open for 60 degrees around one o'clock (screen angles run clockwise from
// three o'clock), drawn clockwise from two o'clock round to twelve.
const RING = { r: 0.29, width: 0.09, start: -Math.PI / 6, sweep: TAU - Math.PI / 3 }

/** Distance to the ring's stroke (round caps) and how far along the sweep the point sits. */
function ring(x: number, y: number): { d: number; t: number } {
  const dx = x - 0.5
  const dy = y - 0.5
  const along = (((Math.atan2(dy, dx) - RING.start) % TAU) + TAU) % TAU
  if (along <= RING.sweep)
    return { d: Math.abs(Math.hypot(dx, dy) - RING.r) - RING.width / 2, t: along / RING.sweep }
  const end = RING.start + RING.sweep
  const toStart = Math.hypot(dx - RING.r * Math.cos(RING.start), dy - RING.r * Math.sin(RING.start))
  const toEnd = Math.hypot(dx - RING.r * Math.cos(end), dy - RING.r * Math.sin(end))
  return toStart < toEnd
    ? { d: toStart - RING.width / 2, t: 0 }
    : { d: toEnd - RING.width / 2, t: 1 }
}

/** Distance to the barbell: a bar with two plates and two collars. */
function barbell(x: number, y: number): number {
  let d = roundRect(x, y, 0.5, 0.5, 0.36, 0.034, 0.017)
  for (const side of [-1, 1]) {
    d = Math.min(d, roundRect(x, y, 0.5 + side * 0.105, 0.5, 0.05, 0.2, 0.02))
    d = Math.min(d, roundRect(x, y, 0.5 + side * 0.155, 0.5, 0.03, 0.12, 0.012))
  }
  return d
}

export interface Art {
  width: number
  height: number
  /** RGB (3 bytes per pixel) or RGBA (4). */
  channels: 3 | 4
  pixels: Uint8Array
}

/**
 * Draws the mark at `size` pixels square, 4 x 4 samples per pixel. `background` true fills the
 * graphite ground (the app icon, opaque as iOS requires); false leaves it clear (the launch mark,
 * drawn over the launch screen's background colour).
 */
export function drawMark(palette: Record<string, Rgb>, size: number, background: boolean): Art {
  const top = need(palette, 'surfaceRaised')
  const bottom = need(palette, 'background')
  const ringFrom = need(palette, 'accentRest')
  const ringTo = need(palette, 'accent')
  const bar = need(palette, 'text')
  const channels = background ? 3 : 4
  const pixels = new Uint8Array(size * size * channels)
  const n = 4
  for (let py = 0; py < size; py += 1)
    for (let px = 0; px < size; px += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < n; sy += 1)
        for (let sx = 0; sx < n; sx += 1) {
          const x = (px + (sx + 0.5) / n) / size
          const y = (py + (sy + 0.5) / n) / size
          let colour: Rgb | null = background ? mix(top, bottom, y) : null
          const onRing = ring(x, y)
          if (onRing.d <= 0) colour = mix(ringFrom, ringTo, onRing.t)
          else if (barbell(x, y) <= 0) colour = bar
          if (colour === null) continue
          r += colour[0]
          g += colour[1]
          b += colour[2]
          a += 1
        }
      const at = (py * size + px) * channels
      if (background) {
        pixels[at] = Math.round(r / a)
        pixels[at + 1] = Math.round(g / a)
        pixels[at + 2] = Math.round(b / a)
      } else if (a > 0) {
        // Straight (not premultiplied) alpha: the covered samples' colour, at their coverage.
        pixels[at] = Math.round(r / a)
        pixels[at + 1] = Math.round(g / a)
        pixels[at + 2] = Math.round(b / a)
        pixels[at + 3] = Math.round((a / (n * n)) * 255)
      }
    }
  return { width: size, height: size, channels, pixels }
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
  return Buffer.concat([head, data, crc])
}

/** A minimal 8-bit PNG: one IHDR, one IDAT (no row filters), IEND. */
export function encodePng(art: Art): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(art.width, 0)
  ihdr.writeUInt32BE(art.height, 4)
  ihdr[8] = 8
  ihdr[9] = art.channels === 3 ? 2 : 6
  const stride = art.width * art.channels
  const raw = Buffer.alloc((stride + 1) * art.height)
  for (let y = 0; y < art.height; y += 1)
    raw.set(art.pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ])
}

if (import.meta.main) {
  const palette = readPalette(readFileSync(TOKENS, 'utf8'))
  writeFileSync(ICON, encodePng(drawMark(palette, 1024, true)))
  writeFileSync(SPLASH, encodePng(drawMark(palette, 1024, false)))
  console.log('wrote app/assets/icon.png and app/assets/splash-icon.png')
}
