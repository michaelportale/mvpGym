// Native adapter for photos.ts over expo-image-picker and expo-file-system. Kept apart so Vitest
// never loads the native modules. Photos live in the documents folder (kept by iOS, included in
// the phone's own backups) and are never uploaded.
//
// Metadata: the picker runs with quality below 1 and the compatible representation, so iOS hands
// over a JPEG (or PNG/GIF) that expo-image-picker re-encodes from the decoded image; no EXIF or
// GPS is carried over. Formats it would pass through untouched (HEIC, WebP, ...) are refused by
// photo-model's photoExtension. Verify on a device (photo taken with location on).
import { Directory, File, Paths } from 'expo-file-system'
import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker'
import type { PhotoFiles } from './photos.ts'

const FOLDER = 'progress-photos'
const QUALITY = 0.9

export function createExpoPhotoFiles(): PhotoFiles {
  const dir = new Directory(Paths.document, FOLDER)
  return {
    async pick() {
      const result = await launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: QUALITY,
        exif: false,
        allowsMultipleSelection: false,
        preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Compatible,
      })
      const asset = result.canceled ? undefined : result.assets[0]
      if (asset === undefined) return null
      return { uri: asset.uri, width: asset.width, height: asset.height }
    },
    async keep(sourceUri, name) {
      dir.create({ intermediates: true, idempotent: true })
      const target = new File(dir, name)
      await new File(sourceUri).copy(target)
    },
    uriOf: (name) => new File(dir, name).uri,
    remove(name) {
      const file = new File(dir, name)
      if (file.exists) file.delete()
    },
    discard(sourceUri) {
      try {
        const file = new File(sourceUri)
        if (file.exists) file.delete()
      } catch {
        // The picker's cache copy; iOS clears the cache folder eventually anyway.
      }
    },
  }
}
