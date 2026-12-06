import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOGUE } from '../core/src/catalogue.ts'
import {
  buildManifest,
  type Fetcher,
  fetchStills,
  MANIFEST,
  SOURCE_COMMIT,
  STILLS_URL,
  stillPaths,
} from './fetch-stills.ts'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const bytesOf = (path: string) => Buffer.from(`jpeg:${path}`)
const PATHS = ['Squat/0.jpg', 'Squat/1.jpg']

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gym-stills-script-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A fake upstream: serves `bytesOf(path)` unless told otherwise; records every URL asked for. */
function fakeFetch(overrides: Record<string, Buffer | number> = {}) {
  const urls: string[] = []
  const fetch: Fetcher = async (url) => {
    urls.push(url)
    const path = url.slice(STILLS_URL.length)
    const body = overrides[path] ?? bytesOf(path)
    if (typeof body === 'number')
      return { ok: false, status: body, arrayBuffer: async () => new ArrayBuffer(0) }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () =>
        body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
    }
  }
  return { fetch, urls }
}

const manifestFor = (paths: string[]) => Object.fromEntries(paths.map((p) => [p, sha(bytesOf(p))]))

describe('fetch-stills', () => {
  it('lists the two frames of every catalogue exercise with images', () => {
    const paths = stillPaths(CATALOGUE)
    expect(paths).toHaveLength(CATALOGUE.filter((e) => e.images.length > 0).length * 2)
    expect(paths).toContain('Alternate_Hammer_Curl/0.jpg')
    expect(() => stillPaths([{ images: ['../app.db'] }])).toThrow(/unexpected still path/)
  })

  it('pins the same upstream commit as the catalogue', () => {
    const catalogueScript = readFileSync(new URL('./build-catalogue.ts', import.meta.url), 'utf8')
    expect(catalogueScript).toContain(`const SOURCE_COMMIT = '${SOURCE_COMMIT}'`)
    expect(STILLS_URL).toBe(
      `https://raw.githubusercontent.com/yuhonas/free-exercise-db/${SOURCE_COMMIT}/exercises/`,
    )
  })

  it('the committed manifest holds a sha-256 for every catalogue still', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, string>
    expect(Object.keys(manifest).sort()).toEqual(stillPaths(CATALOGUE))
    for (const hash of Object.values(manifest)) expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('fetches verified stills into the directory from the pinned commit', async () => {
    const { fetch, urls } = fakeFetch()
    const result = await fetchStills({ paths: PATHS, manifest: manifestFor(PATHS), dir, fetch })
    expect(result).toEqual({ fetched: 2, kept: 0 })
    expect(urls.sort()).toEqual(PATHS.map((p) => `${STILLS_URL}${p}`))
    for (const path of PATHS) expect(readFileSync(join(dir, path))).toEqual(bytesOf(path))
  })

  it('keeps a verified still and refetches a corrupted one', async () => {
    await fetchStills({ paths: PATHS, manifest: manifestFor(PATHS), dir, fetch: fakeFetch().fetch })
    writeFileSync(join(dir, 'Squat/1.jpg'), 'corrupted')
    const { fetch, urls } = fakeFetch()
    const result = await fetchStills({ paths: PATHS, manifest: manifestFor(PATHS), dir, fetch })
    expect(result).toEqual({ fetched: 1, kept: 1 })
    expect(urls).toEqual([`${STILLS_URL}Squat/1.jpg`])
    expect(readFileSync(join(dir, 'Squat/1.jpg'))).toEqual(bytesOf('Squat/1.jpg'))
  })

  it('refuses a still whose sha-256 does not match and writes nothing for it', async () => {
    const { fetch } = fakeFetch({ 'Squat/1.jpg': Buffer.from('tampered') })
    await expect(
      fetchStills({ paths: PATHS, manifest: manifestFor(PATHS), dir, fetch }),
    ).rejects.toThrow(/sha256 mismatch for Squat\/1\.jpg/)
    expect(existsSync(join(dir, 'Squat/1.jpg'))).toBe(false)
  })

  it('refuses a manifest that lacks a still, before any download', async () => {
    const { fetch, urls } = fakeFetch()
    await expect(
      fetchStills({ paths: PATHS, manifest: manifestFor(['Squat/0.jpg']), dir, fetch }),
    ).rejects.toThrow(/manifest has no sha256 for Squat\/1\.jpg/)
    expect(urls).toEqual([])
  })

  it('fails on an upstream http error', async () => {
    const { fetch } = fakeFetch({ 'Squat/0.jpg': 404 })
    await expect(
      fetchStills({ paths: PATHS, manifest: manifestFor(PATHS), dir, fetch }),
    ).rejects.toThrow(/download failed for Squat\/0\.jpg: 404/)
  })

  it('buildManifest hashes every still', async () => {
    const { fetch } = fakeFetch()
    expect(await buildManifest({ paths: PATHS, fetch })).toEqual(manifestFor(PATHS))
  })
})
