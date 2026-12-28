import { spacing } from '../theme/tokens.ts'

/** How far to scroll so a field ends inside its list, with room to spare; 0 when it already does. */
export function hiddenBelow(
  field: { top: number; height: number },
  list: { top: number; height: number },
): number {
  return Math.max(0, field.top + field.height + spacing.lg - (list.top + list.height))
}
