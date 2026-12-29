import { z } from 'zod'

/**
 * The app builds this server asks for, sent with every pull. Build numbers are the UTC time of the
 * build (YYYYMMDDHHmm, see build-testflight.sh); 0 asks for nothing. Raise `minimum` in the same
 * change that stores something older builds cannot read, `recommended` when they only miss out.
 * An older build is told to update; it is never locked out of logging or export.
 */
export const APP_BUILDS: AppBuilds = { minimum: 0, recommended: 0 }

export const appBuildsSchema = z.object({
  minimum: z.int().nonnegative(),
  recommended: z.int().nonnegative(),
})
export type AppBuilds = z.infer<typeof appBuildsSchema>

/** Anything shorter than a date is a development build. */
const FIRST_DATED_BUILD = 200000000000

export function updateNeeded(
  build: number | null,
  builds: AppBuilds | null,
): 'required' | 'recommended' | null {
  if (build === null || build < FIRST_DATED_BUILD || builds === null) return null
  if (build < builds.minimum) return 'required'
  return build < builds.recommended ? 'recommended' : null
}
