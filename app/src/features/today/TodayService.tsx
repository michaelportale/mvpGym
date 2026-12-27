import { RemindersService } from '../reminders/RemindersService.tsx'
import { useWhoopLinks } from '../whoop/use-whoop-links.ts'

/** Always mounted while signed in, whichever tab the app opened on: reminders and WHOOP links. */
export function TodayService() {
  useWhoopLinks()
  return <RemindersService />
}
