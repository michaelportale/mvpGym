import { useEffect, useRef } from 'react'
import {
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  TextInput,
} from 'react-native'
import { usePrefs } from '../app-context.tsx'
import { hiddenBelow } from './hidden-below.ts'

/**
 * For a list that shrinks above the keyboard: scrolls the focused field back into it. The system
 * does so only for a list the keyboard covers, so a field low on the screen would end up hidden.
 */
export function useFieldInView(enabled: boolean) {
  const { reduceMotion } = usePrefs()
  const ref = useRef<ScrollViewInstance>(null)
  const offset = useRef(0)
  useEffect(() => {
    if (!enabled) return
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      const field = TextInput.State.currentlyFocusedInput()
      const list = ref.current?.getNativeScrollRef()
      if (field == null || list == null) return
      list.measureInWindow((_x, top, _width, height) =>
        field.measureInWindow((_fieldX, fieldTop, _fieldWidth, fieldHeight) => {
          const hidden = hiddenBelow({ top: fieldTop, height: fieldHeight }, { top, height })
          if (hidden > 0)
            ref.current?.scrollTo({ y: offset.current + hidden, animated: !reduceMotion })
        }),
      )
    })
    return () => shown.remove()
  }, [enabled, reduceMotion])
  if (!enabled) return {}
  return {
    ref,
    scrollEventThrottle: 16,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y
    },
  }
}
