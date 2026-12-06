// Native adapter for stills.ts over expo-file-system. Kept apart so Vitest never loads the module.
// Stills live in the caches directory: iOS may clear it when space runs low, and the next view
// fetches them again.
import { Directory, File, Paths } from 'expo-file-system'
import type { StillFiles } from './stills.ts'

const FOLDER = 'exercise-stills'

export function createExpoStillFiles(): StillFiles {
  const dir = new Directory(Paths.cache, FOLDER)
  return {
    find(name) {
      const file = new File(dir, name)
      return file.exists ? file.uri : null
    },
    async download(url, name, headers) {
      dir.create({ intermediates: true, idempotent: true })
      const file = await File.downloadFileAsync(url, new File(dir, name), {
        headers: { ...headers },
        idempotent: true,
      })
      return file.uri
    },
  }
}
