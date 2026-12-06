import { describe, expect, it } from 'vitest'
import { appSourceFiles } from '../test-support/source-files.ts'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const FUNCTIONAL = /\brgba?\(|\bhsla?\(/
// A named colour as a style value or JSX attribute: `color: 'white'`, `color="red"`,
// `stroke={'white'}`, `fill="black"`. `none` and `transparent` are not colours.
const NAMED =
  /\b(?:[a-zA-Z]*[cC]olor|stroke|fill)\s*[:=]\s*\{?\s*['"](?!(?:none|transparent)['"])[a-zA-Z]+['"]/
// A size or opacity written as a number instead of a token: `minHeight: 50`, `size={24}`,
// `size = 24`, `opacity: 0.6`. Geometry inside an SVG viewBox (cx, r, d) is not a size.
const SIZE =
  /\b(?:(?:min|max)?(?:[wW]idth|[hH]eight)|size|gap|(?:padding|margin)[A-Za-z]*|fontSize|lineHeight|opacity|borderRadius|border[A-Za-z]*Width|MIN_TARGET)\s*[:=]\s*\{?\s*\d/

function offenders(pattern: (line: string) => boolean): string[] {
  return appSourceFiles()
    .filter((file) => !file.path.startsWith('src/theme/'))
    .flatMap((file) =>
      file.text
        .split('\n')
        .map((line, i) => ({ line, at: `${file.path}:${i + 1}` }))
        .filter(({ line }) => pattern(line))
        .map(({ at, line }) => `${at} ${line.trim()}`),
    )
}

describe('theme', () => {
  it('no colour literals outside theme tokens', () => {
    expect(offenders((l) => HEX.test(l) || FUNCTIONAL.test(l) || NAMED.test(l))).toEqual([])
  })

  it('the colour scan catches JSX attributes and style values', () => {
    for (const line of [
      'color="red"',
      "stroke={'white'}",
      "backgroundColor: 'black'",
      'fill="#fff"',
    ])
      expect(HEX.test(line) || NAMED.test(line)).toBe(true)
    for (const line of ['fill="none"', 'color={colors.accent}', "borderColor: 'transparent'"])
      expect(HEX.test(line) || NAMED.test(line)).toBe(false)
  })

  it('no size or opacity literals outside theme tokens', () => {
    expect(offenders((l) => SIZE.test(l))).toEqual([])
  })
})
