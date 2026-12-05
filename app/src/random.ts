type Fill = (array: Uint8Array) => unknown

const platformFill = (): Fill | null => {
  const crypto = (globalThis as { crypto?: { getRandomValues?: Fill } }).crypto
  return crypto?.getRandomValues?.bind(crypto) ?? null
}

/**
 * Random bytes for uuidv7 ids. Uses crypto.getRandomValues when the runtime has it; Hermes may
 * not, and ids only need uniqueness, so Math.random is an acceptable fallback.
 */
export function randomBytes(length: number, fill: Fill | null = platformFill()): Uint8Array {
  const bytes = new Uint8Array(length)
  if (fill) fill(bytes)
  else for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return bytes
}
