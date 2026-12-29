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

describe('The set editor', () => {
  it('nothing that can change height stands between the weight and its keypad', () => {
    const text = source('src/features/train/SetEditor.tsx')
    const keypad = text.indexOf("state.keypad?.field === 'load' && (")
    expect(keypad).toBeGreaterThan(-1)
    expect(text.indexOf('lines.plates')).toBeGreaterThan(keypad)
    expect(text.indexOf('lines.hint')).toBeGreaterThan(keypad)
  })
})

describe('Moving from one field to the other with the keypad open', () => {
  const editor = source('src/features/train/SetEditor.tsx')

  it('scrolls again once the field has its new place, and is not a close', () => {
    expect(editor).toContain('if (field === name) onTyping?.(fieldTop.current[name])')
    expect(editor).toContain('}, [field !== null])')
  })
})

describe('Session screen', () => {
  const session = source('src/features/train/SessionScreen.tsx')

  it('the plan question names its button as the message does', () => {
    const ask = /title: 'Also update your plan\?'[\s\S]*?\n {4}\}\)/.exec(session)?.[0]
    expect(ask).toContain('Not now keeps the change')
    expect(ask).toContain("cancelLabel: 'Not now'")
  })

  it('the bars over the Focus keypad step aside while a number is typed', () => {
    expect(session).toContain('{last !== null && !typing && (')
    expect(session).toContain('{alertsOff && !typing && (')
    expect(session).toContain('setTyping(open)')
  })

  it('a second tap on Done typing reaches nothing that takes its place', () => {
    const handler = /onTyping=\{\(open\) => \{[\s\S]*?\n {12}\}\}/.exec(session)?.[0]
    expect(handler).toContain('if (!open) settleTouches()')
    // Around the Focus view and the docks: Done, Skip and Undo can each land under the finger.
    const held = session.indexOf("pointerEvents={touchesHeld ? 'none' : 'auto'}")
    expect(held).toBeGreaterThan(-1)
    expect(held).toBeLessThan(session.indexOf('<FocusView'))
    // Without it the view exists only while touches are held, and making it loses the scroll to the top.
    expect(session.slice(held - 80, held)).toContain('collapsable={false}')
  })

  it('a folded exercise says when one of its sets has an edit that is not saved', () => {
    const folded = /if \(finished && !open\)[\s\S]*?<\/Card>/.exec(session)?.[0]
    expect(folded).toContain('Edit not saved')
    expect(folded).toContain("', edit not saved'")
  })
})

describe('Diagnostics', () => {
  it('the long server history ID goes under its label, which it would squeeze out', () => {
    const path = 'src/features/diagnostics/DiagnosticsScreen.tsx'
    const row = jsxTags(path, source(path), ['ListRow']).find(
      (tag) => attr(tag, 'title') === 'Server history',
    )
    expect(row && attr(row, 'detail')).toContain('historyId')
    expect(row && attr(row, 'value')).toBeNull()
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
