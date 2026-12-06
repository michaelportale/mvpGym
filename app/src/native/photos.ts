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
  /** Copies a picked file into the app's own photo folder as `name`. */
  keep(sourceUri: string, name: string): Promise<void>
  /**
   * The current URI of a kept file. Resolved on every read: iOS can move the app's container on
   * an update or reinstall, so only the file name is ever stored.
   */
  uriOf(name: string): string
  /** Deletes a kept file by name. A missing file is not an error. */
  remove(name: string): void
  /** Deletes the picker's temporary copy. A missing file is not an error; never throws. */
  discard(sourceUri: string): void
}

export interface FakePhotoFiles extends PhotoFiles {
  /** Kept files by name. */
  files: Set<string>
  /** Picker temp copies deleted, in order. */
  discarded: string[]
  /** Where kept files resolve; a test moves it to stand in for a moved app container. */
  root: string
  /** The next pick's answer: a photo, null (cancelled) or an Error (picker failed). */
  next: PickedPhoto | null | Error
  failKeep: boolean
  /** Make `remove` throw, as a file that cannot be deleted does. */
  failRemove: boolean
}

export function createMemoryPhotoFiles(): FakePhotoFiles {
  const fake: FakePhotoFiles = {
    files: new Set(),
    discarded: [],
    root: 'file:///documents/progress-photos/',
    next: null,
    failKeep: false,
    failRemove: false,
    async pick() {
      if (fake.next instanceof Error) throw fake.next
      return fake.next
    },
    async keep(_sourceUri, name) {
      if (fake.failKeep) throw new Error('disk full')
      fake.files.add(name)
    },
    uriOf: (name) => `${fake.root}${name}`,
    remove(name) {
      if (fake.failRemove) throw new Error('cannot delete')
      fake.files.delete(name)
    },
    discard(sourceUri) {
      fake.discarded.push(sourceUri)
    },
  }
  return fake
}
