// The phone's progress photos for screens: one store for the app, and a re-render of every
// screen that shows photos after any add or delete.
import { useEffect, useState } from 'react'
import { useView } from '../../app-context.tsx'
import { createAppPhotos } from '../../platform.ts'
import { newRowId } from '../train/use-train.ts'
import { type AddPhoto, addPhoto, deletePhoto, type PhotoDeps } from './photo-model.ts'
import type { Photo } from './photo-store.ts'

let deps: PhotoDeps | null = null
const listeners = new Set<() => void>()
const changed = () => {
  for (const listener of [...listeners]) listener()
}

function photoDeps(): PhotoDeps {
  deps ??= { ...createAppPhotos(), newId: newRowId, nowMs: () => Date.now() }
  return deps
}

/** A photo's file URI under the current documents folder (resolved on each read, never stored). */
export function photoUri(photo: Photo): string {
  return photoDeps().files.uriOf(photo.file)
}

export function usePhotos(): {
  photos: Photo[]
  add(workoutId: string): Promise<AddPhoto>
  remove(id: string): void
} {
  const view = useView()
  const [, setTick] = useState(0)
  useEffect(() => {
    const listener = () => setTick((n) => n + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  const d = photoDeps()
  return {
    photos: d.store.list(),
    async add(workoutId) {
      const result = await addPhoto(view, workoutId, d)
      if (result.status === 'added') changed()
      return result
    },
    remove(id) {
      try {
        deletePhoto(id, d)
      } finally {
        changed()
      }
    },
  }
}
