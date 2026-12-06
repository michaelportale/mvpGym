// Native wiring only: the system file picker (expo-file-system's File.pickFileAsync; on iOS it
// hands back a temporary copy, leaving the original untouched).
import { File } from 'expo-file-system'

/** A picked text file's name and contents, or null when the picker was cancelled. */
export async function pickTextFile(): Promise<{ name: string; text: string } | null> {
  const picked = await File.pickFileAsync({
    mimeTypes: ['text/csv', 'text/comma-separated-values', 'text/plain'],
  })
  if (picked.canceled) return null
  return { name: picked.result.name, text: await picked.result.text() }
}
