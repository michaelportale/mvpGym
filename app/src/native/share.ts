// Native wiring only: nothing here runs under Vitest. Hands a file or text to the iOS share sheet
// with React Native's built-in Share (no expo-sharing). Files are written to the cache folder.
import { File, Paths } from 'expo-file-system'
import type { RefObject } from 'react'
import { Share, type ViewInstance } from 'react-native'
import { captureRef, releaseCapture } from 'react-native-view-shot'
import { shareCard } from './card-share.ts'
import { shareThroughTempFile, type TempFiles } from './temp-share.ts'

const cacheFiles: TempFiles = {
  async write(name, text) {
    const file = new File(Paths.cache, name)
    if (file.exists) file.delete()
    file.create()
    await file.write(text)
    return file.uri
  },
  remove(name) {
    const file = new File(Paths.cache, name)
    if (file.exists) file.delete()
  },
}

/**
 * Writes `text` to a cache file named `filename`, opens the share sheet on it and deletes the
 * file once the sheet closes (Share.share resolves on dismissal).
 */
export async function shareTextFile(filename: string, text: string): Promise<void> {
  await shareThroughTempFile(
    cacheFiles,
    async (url, title) => {
      await Share.share({ url, title })
    },
    filename,
    text,
  )
}

/** Opens the share sheet on plain text (its Copy action is the built-in way to copy). */
export async function shareText(text: string): Promise<void> {
  await Share.share({ message: text })
}

/**
 * Opens the share sheet on a PNG of the view on screen (iOS takes a file `url`); when the
 * picture cannot be taken, on `fallbackText` instead. The PNG is deleted once the sheet closes.
 */
export function shareViewImage(
  view: RefObject<ViewInstance | null>,
  fallbackText: string,
): Promise<'image' | 'text'> {
  return shareCard(
    {
      capture: async () => {
        if (view.current === null) throw new Error('card not on screen')
        return captureRef(view, { format: 'png', result: 'tmpfile' })
      },
      shareImage: async (url) => {
        await Share.share({ url })
      },
      shareText,
      release: releaseCapture,
    },
    fallbackText,
  )
}
