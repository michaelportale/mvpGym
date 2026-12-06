// Native wiring only: nothing here runs under Vitest. Hands a file or text to the iOS share sheet
// with React Native's built-in Share (no expo-sharing). Files are written to the cache folder.
import { File, Paths } from 'expo-file-system'
import { Share } from 'react-native'

/** Writes `text` to a cache file named `filename` and opens the share sheet on it. */
export async function shareTextFile(filename: string, text: string): Promise<void> {
  const file = new File(Paths.cache, filename)
  if (file.exists) file.delete()
  file.create()
  await file.write(text)
  await Share.share({ url: file.uri, title: filename })
}

/** Opens the share sheet on plain text (its Copy action is the built-in way to copy). */
export async function shareText(text: string): Promise<void> {
  await Share.share({ message: text })
}
