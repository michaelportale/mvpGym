// The phone's cache of exercise stills (D9), behind a port so models test without the file system.
// expo-stills.ts adapts expo-file-system; createMemoryStillFiles is the fake for tests.

export interface StillFiles {
  /** The local URI of a cached file, or null when it is not cached. */
  find(name: string): string | null
  /** Downloads `url` into the cache as `name` and resolves its local URI. Rejects on failure. */
  download(url: string, name: string, headers: Readonly<Record<string, string>>): Promise<string>
}

/** In-memory StillFiles: `fail` makes a download reject; `requests` records each download. */
export function createMemoryStillFiles(): StillFiles & {
  fail: boolean
  requests: { url: string; name: string; headers: Readonly<Record<string, string>> }[]
  files: Map<string, string>
} {
  const files = new Map<string, string>()
  const fake = {
    fail: false,
    requests: [] as { url: string; name: string; headers: Readonly<Record<string, string>> }[],
    files,
    find: (name: string) => files.get(name) ?? null,
    async download(url: string, name: string, headers: Readonly<Record<string, string>>) {
      fake.requests.push({ url, name, headers })
      if (fake.fail) throw new Error('offline')
      const uri = `file:///cache/exercise-stills/${name}`
      files.set(name, uri)
      return uri
    },
  }
  return fake
}
