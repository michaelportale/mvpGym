import { describe, expect, it } from 'vitest'
import { appSourceFiles } from '../test-support/source-files.ts'

// Every tap target goes through ui/Tap, which pads its hit area to 44 pt.
const RAW_PRESSABLE =
  /import\s*\{[^}]*\b(Pressable|TouchableOpacity|TouchableHighlight)\b[^}]*\}\s*from\s*['"]react-native['"]/

describe('ui', () => {
  it('every Pressable in screens has a hit area of at least 44 (no Pressable outside ui/)', () => {
    const offenders = appSourceFiles()
      .filter((file) => !file.path.startsWith('src/ui/'))
      .filter((file) => RAW_PRESSABLE.test(file.text))
      .map((file) => file.path)
    expect(offenders).toEqual([])
  })
})
