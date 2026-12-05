import { type ReactNode, useEffect, useRef } from 'react'
import { Animated } from 'react-native'
import { usePrefs } from '../app-context.tsx'
import { type MotionName, motionDuration } from '../theme/tokens.ts'

/**
 * Fades (and optionally pops) its children in on mount (F5: the done mark pops, the rest dock
 * cross-fades). Instant under Reduce Motion; nothing waits for it, and a re-render interrupts it.
 */
export function FadeIn({
  children,
  motion = 'standard',
  pop = false,
}: {
  children: ReactNode
  motion?: MotionName
  pop?: boolean
}) {
  const { reduceMotion } = usePrefs()
  const progress = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: motionDuration(motion, reduceMotion),
      useNativeDriver: true,
    })
    animation.start()
    return () => animation.stop()
  }, [progress, motion, reduceMotion])
  const scale = pop ? progress.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) : 1
  return (
    <Animated.View style={{ opacity: progress, transform: [{ scale }] }}>{children}</Animated.View>
  )
}
