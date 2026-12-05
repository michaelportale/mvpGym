import { describe, expect, it } from 'vitest'
import { appSourceFiles } from '../test-support/source-files.ts'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const FUNCTIONAL = /\brgba?\(|\bhsla?\(/
// A named colour as a style value, e.g. `color: 'white'` or `backgroundColor: "black"`.
const NAMED = /[cC]olor\s*:\s*['"](?!transparent['"])[a-zA-Z]+['"]/

describe('theme', () => {
  it('no colour literals outside theme tokens', () => {
    const offenders = appSourceFiles()
      .filter((file) => !file.path.startsWith('src/theme/'))
      .flatMap((file) =>
        file.text
          .split('\n')
          .map((line, i) => ({ line, at: `${file.path}:${i + 1}` }))
          .filter(({ line }) => HEX.test(line) || FUNCTIONAL.test(line) || NAMED.test(line))
          .map(({ at, line }) => `${at} ${line.trim()}`),
      )
    expect(offenders).toEqual([])
  })
})
