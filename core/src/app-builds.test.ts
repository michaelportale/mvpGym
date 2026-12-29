import { expect, it } from 'vitest'
import { updateNeeded } from './app-builds.ts'

const builds = { minimum: 202612010000, recommended: 202612200000 }

it.each([
  [202611300000, 'required'],
  [202612010000, 'recommended'],
  [202612200000, null],
  [2, null], // a development build has no date in its number, so it is never called old
  [null, null],
] as const)('build %s against the server gives %s', (build, needed) => {
  expect(updateNeeded(build, builds)).toBe(needed)
})

it('says nothing when the server does not name any build', () => {
  expect(updateNeeded(202612010000, null)).toBeNull()
})
