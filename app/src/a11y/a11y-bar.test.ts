// F4 standing bar, checked across every screen by scanning the source (the device pass covers the
// rest: VoiceOver swipe-through, largest text, Reduce Motion, Reduce Transparency).
import { describe, expect, it } from 'vitest'
import { attr, jsxTags } from '../test-support/jsx-tags.ts'
import { appSourceFiles } from '../test-support/source-files.ts'
import { MIN_TARGET, sizes } from '../theme/tokens.ts'

const screens = () => appSourceFiles().filter((f) => f.path.endsWith('.tsx'))

/** Symbols VoiceOver reads badly or not at all ("multiplied by", "minus sign", nothing). */
const SYMBOL = /[×−–—·⌫+]/
/** Unit shorthand in spoken text: "kg", "lb", "lbs", or a unit interpolated as-is. */
const SHORTHAND = /\b(kg|lbs?)\b|\$\{unit\}/
/** Display text with units or symbols built by a formatter, never spoken as words. */
const FORMATTED = /\b(loadText|plateText|clockText|setRowText|durationText)\(/

/** Symbols written in the text itself, not inside an interpolated `${...}` expression. */
const literalSymbol = (text: string) => SYMBOL.test(text.replace(/\$\{[^}]*\}/g, ''))

describe('a11y bar (F4)', () => {
  it('jsx tag scan finds attributes across lines, arrows and template literals', () => {
    const label = '`Move $' + '{name} up`'
    const text = [
      '<Tap',
      '  onPress={() => go(a > b)}',
      `  accessibilityLabel={${label}}`,
      '>',
      '<Button title="Up" />',
    ].join('\n')
    const [tap, button] = jsxTags('x.tsx', text, ['Tap', 'Button'])
    expect(tap?.at).toBe('x.tsx:1')
    expect(tap && attr(tap, 'accessibilityLabel')).toBe(label)
    expect(button && attr(button, 'title')).toBe('Up')
    expect(button && attr(button, 'accessibilityLabel')).toBeNull()
  })

  it('every tappable has a spoken label', () => {
    const missing = screens()
      .flatMap((f) => jsxTags(f.path, f.text, ['Tap']))
      .filter(
        (tag) => attr(tag, 'accessibilityLabel') === null && attr(tag, 'accessible') !== 'false',
      )
      .map((tag) => tag.at)
    expect(missing).toEqual([])
  })

  it('a button whose title has symbols or units speaks a label in words instead', () => {
    const offenders = screens()
      .flatMap((f) => jsxTags(f.path, f.text, ['Button']))
      .filter((tag) => {
        const title = attr(tag, 'title') ?? ''
        return (
          (literalSymbol(title) || SHORTHAND.test(title) || FORMATTED.test(title)) &&
          attr(tag, 'accessibilityLabel') === null
        )
      })
      .map((tag) => `${tag.at} ${attr(tag, 'title')}`)
    expect(offenders).toEqual([])
  })

  it('spoken labels read as words: no symbols, no unit shorthand, no display formatters', () => {
    const offenders = screens()
      .flatMap((f) => jsxTags(f.path, f.text, ['[A-Z][A-Za-z.]*']))
      .flatMap((tag) => {
        const label = attr(tag, 'accessibilityLabel')
        return label !== null &&
          (literalSymbol(label) || SHORTHAND.test(label) || FORMATTED.test(label))
          ? [`${tag.at} ${label}`]
          : []
      })
    expect(offenders).toEqual([])
  })

  it('a list row showing figures with symbols or units speaks them through its spoken prop', () => {
    // ListRow builds its label from title, detail and value; a shown "100 kg × 5" needs
    // valueLabel (or detailLabel) in words. A " · " separator is worded by ListRow itself.
    const shownFigures = (text: string) =>
      literalSymbol(text.replaceAll('·', '')) || SHORTHAND.test(text) || FORMATTED.test(text)
    const offenders = screens()
      .flatMap((f) => jsxTags(f.path, f.text, ['ListRow']))
      .flatMap((tag) =>
        (['title', 'detail', 'value'] as const).flatMap((prop) => {
          const shown = attr(tag, prop)
          return shown !== null && shownFigures(shown) && attr(tag, `${prop}Label`) === null
            ? [`${tag.at} ${prop}`]
            : []
        }),
      )
    expect(offenders).toEqual([])
  })

  it('text shown with symbols or units carries a spoken label in words', () => {
    // A Text whose children are formatted loads ("40 kg × 5") must say them as words.
    const offenders = screens().flatMap((f) =>
      [...f.text.matchAll(/<Text\b([^>]*)>([^<]*)<\/Text>/g)].flatMap((m) => {
        const [, attrs = '', body = ''] = m
        const shown = /×/.test(body) || /\bloadText\(/.test(body)
        if (
          !shown ||
          /accessibilityLabel|accessible=\{false\}|accessibilityElementsHidden/.test(attrs)
        )
          return []
        // Inside a labelled Tap the row label is spoken instead (checked above).
        const before = f.text.slice(0, m.index)
        // Only an unclosed, not self-closing <Tap> wraps this text.
        const open = jsxTags(f.path, before, ['Tap']).at(-1)
        if (open && !open.selfClosing && open.index > before.lastIndexOf('</Tap>')) return []
        return [`${f.path}:${before.split('\n').length}`]
      }),
    )
    expect(offenders).toEqual([])
  })

  it('every text follows Dynamic Type with a cap (only ui/Text and ui/TextField render text)', () => {
    const raw = /import\s*\{[^}]*\b(Text|TextInput)\b[^}]*\}\s*from\s*['"]react-native['"]/
    const offenders = appSourceFiles()
      .filter((f) => !f.path.startsWith('src/ui/'))
      .filter((f) => raw.test(f.text) || /allowFontScaling=\{false\}/.test(f.text))
      .map((f) => f.path)
    expect(offenders).toEqual([])
  })

  it('every animation is instant under Reduce Motion', () => {
    const animates =
      /\bAnimated\.(timing|spring|decay)\b|\bLayoutAnimation\b|animationType=|animated:\s*true/
    const offenders = appSourceFiles()
      .filter((f) => !f.path.endsWith('.test.ts'))
      .filter((f) => animates.test(f.text) && !/\breduceMotion\b/.test(f.text))
      .map((f) => f.path)
    expect(offenders).toEqual([])
  })

  it('only ui/ controls take presses, so every target gets the 44 pt hit area', () => {
    const offenders = screens()
      .filter((f) => !f.path.startsWith('src/ui/'))
      .flatMap((f) => jsxTags(f.path, f.text, ['View', 'Text', 'Image', 'ScrollView']))
      .filter((tag) => /\bon(Press|LongPress)\b/.test(tag.attrs))
      .map((tag) => tag.at)
    expect(offenders).toEqual([])
  })

  it('fixed control sizes meet 44 pt, and keypad keys 56 pt', () => {
    expect(MIN_TARGET).toBeGreaterThanOrEqual(44)
    expect(sizes.key).toBeGreaterThanOrEqual(56)
    for (const size of [sizes.button, sizes.field, sizes.tabBar])
      expect(size).toBeGreaterThanOrEqual(MIN_TARGET)
  })
})
