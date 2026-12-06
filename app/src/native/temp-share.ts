// An export file holds all training data, so it lives only while the share sheet is open: it is
// written to the cache folder, shared, then deleted whether the share worked or not. Kept apart
// from share.ts so Vitest never loads the native modules.

export interface TempFiles {
  /** Writes `text` to a fresh file named `name`; resolves its URI. */
  write(name: string, text: string): Promise<string>
  /** Deletes the file. A missing file is not an error. */
  remove(name: string): void
}

export async function shareThroughTempFile(
  files: TempFiles,
  share: (uri: string, name: string) => Promise<void>,
  name: string,
  text: string,
): Promise<void> {
  try {
    await share(await files.write(name, text), name)
  } finally {
    try {
      files.remove(name)
    } catch {
      // The cache folder is cleared by iOS eventually; the share result matters more.
    }
  }
}
