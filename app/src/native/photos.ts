// Progress photos stay on this phone (D19): never synced, never uploaded. The model talks to this
// port; expo-photos.ts adapts expo-image-picker and expo-file-system, and createMemoryPhotoFiles
// stands in for them under Vitest.

export interface PickedPhoto {
  /** A temporary file the picker wrote (already re-encoded; see expo-photos.ts). */
  uri: string
  width: number
  height: number
}

export interface PhotoFiles {
  /** Shows the system photo picker; null when the user cancels. Rejects when it fails. */
  pick(): Promise<PickedPhoto | null>
  /** Copies a picked file into the app's own photo folder as `name`; resolves its local URI. */
  keep(sourceUri: string, name: string): Promise<string>
  /** Deletes a kept file. A missing file is not an error. */
  remove(uri: string): void
}

export interface FakePhotoFiles extends PhotoFiles {
  /** Kept files by URI. */
  files: Set<string>
  /** The next pick's answer: a photo, null (cancelled) or an Error (picker failed). */
  next: PickedPhoto | null | Error
  failKeep: boolean
}

export function createMemoryPhotoFiles(): FakePhotoFiles {
  const fake: FakePhotoFiles = {
    files: new Set(),
    next: null,
    failKeep: false,
    async pick() {
      if (fake.next instanceof Error) throw fake.next
      return fake.next
    },
    async keep(_sourceUri, name) {
      if (fake.failKeep) throw new Error('disk full')
      const uri = `file:///documents/progress-photos/${name}`
      fake.files.add(uri)
      return uri
    },
    remove(uri) {
      fake.files.delete(uri)
    },
  }
  return fake
}
