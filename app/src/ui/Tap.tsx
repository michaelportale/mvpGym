import { useState } from 'react'
import {
  type LayoutChangeEvent,
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { hitSlopFor } from './hit-slop.ts'

export type TapProps = Omit<PressableProps, 'hitSlop' | 'style'> & { style?: StyleProp<ViewStyle> }

/**
 * The only tappable primitive. Measures itself and pads its hit area to at least 44 x 44 pt, dims
 * while pressed, and defaults to the button role.
 */
export function Tap({ onLayout, style, accessibilityRole = 'button', ...props }: TapProps) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const measure = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    onLayout?.(event)
  }
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      {...props}
      hitSlop={hitSlopFor(size.width, size.height)}
      onLayout={measure}
      style={({ pressed }) => [
        style,
        pressed && { opacity: 0.6 },
        props.disabled && { opacity: 0.4 },
      ]}
    />
  )
}
