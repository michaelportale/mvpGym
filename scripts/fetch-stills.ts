// Fetches the free-exercise-db stills (two per catalogue exercise, D9) at the catalogue's pinned
// commit into the server's stills directory, checking each against the committed SHA-256
// manifest. The stills are never committed. Run: `npm run stills`. `--write-manifest` re-hashes the
// upstream files into the manifest (network; review the diff like `npm run catalogue`).
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CATALOGUE } from '../core/src/catalogue.ts'
import { stillsDirFrom } from '../server/src/stills.ts'

/** Must equal build-catalogue.ts's SOURCE_COMMIT (a test checks). */
export const SOURCE_COMMIT = 'f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5'
export const STILLS_URL = `https://raw.githubusercontent.com/yuhonas/free-exercise-db/${SOURCE_COMMIT}/exercises/`
export const MANIFEST = new URL('./stills.sha256.json', import.meta.url)
export const CONCURRENCY = 8

export type Manifest = Record<string, string>
export type Fetcher = (
  url: string,
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>

const STILL_PATH = /^[A-Za-z0-9_-]{1,64}\/\d\.jpg$/

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Every still the catalogue lists, sorted. Throws on a path that is not `<id>/<n>.jpg`. */
export function stillPaths(catalogue: readonly { images: readonly string[] }[]): string[] {
  const paths = catalogue.flatMap((exercise) => exercise.images)
  for (const path of paths) {
    if (!STILL_PATH.test(path)) throw new Error(`unexpected still path: ${path}`)
  }
  return [...new Set(paths)].sort()
}

async function download(fetch: Fetcher, path: string): Promise<Buffer> {
  const response = await fetch(`${STILLS_URL}${path}`)
  if (!response.ok) throw new Error(`download failed for ${path}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Runs `task` over `items`, `limit` at a time; the first failure rejects (in-flight ones finish). */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++] as T
      try {
        await task(item)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

function readHash(file: string): string | null {
  try {
    return sha256(readFileSync(file))
  } catch {
    return null
  }
}

/**
 * Downloads each still the directory lacks (or holds with the wrong hash), verifies it against
 * the manifest, and writes it through a temp file. A mismatch rejects and writes nothing for it.
 */
export async function fetchStills(opts: {
  paths: readonly string[]
  manifest: Manifest
  dir: string
  fetch: Fetcher
  concurrency?: number
}): Promise<{ fetched: number; kept: number }> {
  const { paths, manifest, dir, fetch } = opts
  for (const path of paths) {
    if (!STILL_PATH.test(path)) throw new Error(`unexpected still path: ${path}`)
    if (!/^[0-9a-f]{64}$/.test(manifest[path] ?? ''))
      throw new Error(`manifest has no sha256 for ${path}`)
  }
  let fetched = 0
  let kept = 0
  await eachLimited(paths, opts.concurrency ?? CONCURRENCY, async (path) => {
    const expected = manifest[path] as string
    const file = join(dir, path)
    if (readHash(file) === expected) {
      kept += 1
      return
    }
    const body = await download(fetch, path)
    const actual = sha256(body)
    if (actual !== expected)
      throw new Error(`sha256 mismatch for ${path}: expected ${expected}, got ${actual}`)
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    rmSync(tmp, { force: true })
    writeFileSync(tmp, body)
    renameSync(tmp, file)
    fetched += 1
  })
  return { fetched, kept }
}

/** Downloads every still and records its SHA-256, keyed and sorted by path. */
export async function buildManifest(opts: {
  paths: readonly string[]
  fetch: Fetcher
  concurrency?: number
}): Promise<Manifest> {
  const hashes = new Map<string, string>()
  await eachLimited(opts.paths, opts.concurrency ?? CONCURRENCY, async (path) => {
    hashes.set(path, sha256(await download(opts.fetch, path)))
  })
  return Object.fromEntries([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.some((arg) => arg !== '--write-manifest'))
    throw new Error('usage: node scripts/fetch-stills.ts [--write-manifest]')
  const paths = stillPaths(CATALOGUE)
  const fetch: Fetcher = (url) => globalThis.fetch(url)
  if (args.includes('--write-manifest')) {
    const manifest = await buildManifest({ paths, fetch })
    writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`wrote ${Object.keys(manifest).length} hashes`)
  } else {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest
    const dir = stillsDirFrom(process.env)
    const { fetched, kept } = await fetchStills({ paths, manifest, dir, fetch })
    console.log(`stills in ${dir}: ${fetched} fetched, ${kept} already verified`)
  }
}
