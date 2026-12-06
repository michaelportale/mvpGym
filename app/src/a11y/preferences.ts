/**
 * Read one platform accessibility preference (Reduce Motion, Reduce Transparency). A platform that
 * can't report it (no reader, a throw, a rejection) means "no preference": never a crash, never
 * "reduced" (F4.8).
 */
export async function readPreference(
  reader: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (reader === undefined) return false
  try {
    return (await reader()) === true
  } catch {
    return false
  }
}
