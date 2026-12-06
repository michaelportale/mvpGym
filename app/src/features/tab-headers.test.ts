import { describe, expect, it } from 'vitest'
import { attr, jsxTags } from '../test-support/jsx-tags.ts'
import { appSourceFiles } from '../test-support/source-files.ts'

// The screens a tab opens on (Train opens on Start or the open session).
const TAB_ROOTS = [
  'src/features/today/TodayScreen.tsx',
  'src/features/plan/PlanScreen.tsx',
  'src/features/train/StartScreen.tsx',
  'src/features/train/SessionScreen.tsx',
  'src/features/progress/ProgressScreen.tsx',
  'src/features/exercises/ExercisesScreen.tsx',
]

describe('tab headers', () => {
  it('every tab root shows the sync badge in its header', () => {
    const files = new Map(appSourceFiles().map((f) => [f.path, f.text]))
    const missing = TAB_ROOTS.flatMap((path) =>
      jsxTags(path, files.get(path) ?? '', ['Screen'])
        .filter((tag) => attr(tag, 'sync') === null)
        .map((tag) => tag.at),
    )
    expect(missing).toEqual([])
  })
})
