import { describe, expect, it } from 'vitest'
import { attr, jsxTags } from '../test-support/jsx-tags.ts'
import { appSourceFiles } from '../test-support/source-files.ts'

// Wiring no test can render here: these components need a device, so their source is read.
const sources = new Map(appSourceFiles().map((f) => [f.path, f.text]))
const source = (path: string): string => {
  const text = sources.get(path)
  if (text === undefined) throw new Error(`no file ${path}`)
  return text
}

describe('Screen and the keyboard', () => {
  it('a hidden screen neither moves for the keyboard nor scrolls to a field', () => {
    const path = 'src/ui/Screen.tsx'
    const text = source(path)
    const flag = /const (\w+) = pinned && nav\.onScreen/.exec(text)?.[1]
    expect(flag).toBeDefined()
    expect(text).toContain(`useFieldInView(${flag})`)
    const [avoiding] = jsxTags(path, text, ['KeyboardAvoidingView'])
    expect(avoiding && attr(avoiding, 'enabled')).toBe(flag)
  })
})

describe('Plan sheets', () => {
  it.each(['DaySheet', 'RotationSheet'])('a refused pick in %s pauses the next tap', (name) => {
    const finish = /function finish\([\s\S]*?\n {2}\}/.exec(
      source(`src/features/plan/${name}.tsx`),
    )?.[0]
    expect(finish).toContain("if (!feedback.report(outcome, said)) return 'refused'")
  })
})
