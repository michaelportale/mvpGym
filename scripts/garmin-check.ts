import { type FitSummary, lapSplits } from '@gym-next/core'
import {
  createGarminClient,
  type GarminClient,
  garminConfigFrom,
  garminKeyWarningText,
} from '../server/src/garmin.ts'

// The owner's first live call to the Garmin Personal API (step 10b): exchange the key, list the
// last 14 days and summarise the newest activity's FIT file. It prints to the terminal only and
// stores nothing. Run it yourself once the key exists:
//
//   GARMIN_API_KEY=... GARMIN_API_KEY_EXPIRES=YYYY-MM-DD node scripts/garmin-check.ts
//
// It also proves the three things Garmin's pages do not document (see server/src/garmin.ts).

const DAYS = 14

const clock = (seconds: number | null): string => {
  if (seconds === null) return 'no time'
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
const km = (metres: number | null): string =>
  metres === null ? 'no distance' : `${(metres / 1000).toFixed(2)} km`

function printSummary(summary: FitSummary, print: (line: string) => void) {
  print(`  ${summary.sport}, ${km(summary.distanceM)}, ${clock(summary.timerS)}`)
  if (summary.sessions > 1) print(`  multisport: first of ${summary.sessions} sessions shown`)
  for (const split of lapSplits(summary)) {
    const pace =
      split.paceSecondsPerKm === null ? 'no pace' : `${clock(split.paceSecondsPerKm)} /km`
    const hr = split.avgHr === null ? '' : `, ${split.avgHr} bpm`
    print(`  lap ${split.lap}: ${km(split.distanceM)}, ${clock(split.timerS)}, ${pace}${hr}`)
  }
}

/** True when every step worked. `today` is YYYY-MM-DD. */
export async function garminCheck(
  client: GarminClient,
  today: string,
  print: (line: string) => void,
): Promise<boolean> {
  const warning = client.keyWarning()
  if (warning !== null) print(garminKeyWarningText(warning))
  const from = new Date(Date.parse(`${today}T00:00:00.000Z`) - DAYS * 24 * 60 * 60 * 1000)
  const list = await client.activities({
    startDate: from.toISOString().slice(0, 10),
    endDate: today,
    limit: 5,
  })
  print(`${list.length} ${list.length === 1 ? 'activity' : 'activities'} in the last ${DAYS} days`)
  const newest = list[0]
  if (newest === undefined) return true
  print(
    `Newest: ${newest.typeKey ?? 'unknown type'}, ${newest.startTimeGMT ?? 'no start time'} GMT`,
  )
  const file = await client.activityFile(newest.activityId)
  if (!file.ok) {
    print(`  its file could not be summarised: ${file.reason}`)
    return false
  }
  printSummary(file.summary, print)
  return true
}

if (import.meta.main) {
  const config = garminConfigFrom(process.env)
  if (config === null) {
    console.error('Set GARMIN_API_KEY (and GARMIN_API_KEY_EXPIRES) first.')
    process.exit(1)
  }
  delete process.env.GARMIN_API_KEY
  try {
    const ok = await garminCheck(
      createGarminClient({ config }),
      new Date().toISOString().slice(0, 10),
      (line) => console.log(line),
    )
    process.exit(ok ? 0 : 1)
  } catch (error) {
    // A GarminError never carries the key, the token or Garmin's own text.
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : 'failed')
    process.exit(1)
  }
}
