// The slice of node:fs the static source scans use. The app compiles without @types/node, and
// these scans only ever run under Vitest.
declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string
  export function readdirSync(path: URL | string, options: { recursive: true }): string[]
}
