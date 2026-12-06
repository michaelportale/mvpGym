import { isoAtOffset } from '@gym-next/core'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "4 Dec 2026, 09:05" for a server timestamp, read at the device's UTC offset. */
export function whenText(iso: string, offsetMinutes: number): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'unknown time'
  const local = isoAtOffset(ms, offsetMinutes)
  const month = MONTHS[Number(local.slice(5, 7)) - 1] ?? ''
  return `${Number(local.slice(8, 10))} ${month} ${local.slice(0, 4)}, ${local.slice(11, 16)}`
}

/** The device's current UTC offset in minutes (east positive). */
export const deviceOffset = (ms: number = Date.now()): number => -new Date(ms).getTimezoneOffset()
