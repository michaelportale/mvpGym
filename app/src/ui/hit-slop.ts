/** Smallest tap target in points (F4.6). */
export const MIN_TARGET = 44

export interface Insets {
  top: number
  bottom: number
  left: number
  right: number
}

/** Hit slop that grows a measured `width` x `height` target to at least 44 x 44 pt. */
export function hitSlopFor(width: number, height: number, min = MIN_TARGET): Insets {
  const x = Math.max(0, (min - width) / 2)
  const y = Math.max(0, (min - height) / 2)
  return { top: y, bottom: y, left: x, right: x }
}
