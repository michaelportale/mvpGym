// Tests only: lists the app's own source files for static scans.
import { readdirSync, readFileSync } from 'node:fs'

const APP_ROOT = new URL('../../', import.meta.url)

export interface SourceFile {
  /** Path from the app root, with forward slashes, e.g. `src/ui/Tap.tsx`. */
  path: string
  text: string
}

/** `App.tsx` plus every `.ts`/`.tsx` under `src/` (tests included), excluding type declarations. */
export function appSourceFiles(): SourceFile[] {
  const src = readdirSync(new URL('src/', APP_ROOT), { recursive: true })
    .map((file) => `src/${file.replaceAll('\\', '/')}`)
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
  return ['App.tsx', ...src].sort().map((path) => ({
    path,
    text: readFileSync(new URL(path, APP_ROOT), 'utf8'),
  }))
}
