import { useRef, useState } from 'react'
import {
  type AccessibilityActionEvent,
  Image,
  type LayoutChangeEvent,
  PanResponder,
  StyleSheet,
  View,
} from 'react-native'
import { colors, sizes, spacing } from '../../theme/tokens.ts'
import { Screen, Text } from '../../ui/index.ts'
import { compareView } from './photo-model.ts'
import type { Photo } from './photo-store.ts'
import { photoUri } from './use-photos.ts'

const STEP = 0.1

/**
 * Before and after with a drag handle: the earlier photo shows left of the handle, the later one
 * right of it, matching the labels. VoiceOver adjusts the split in steps of 10%.
 */
export function CompareScreen({ a, b }: { a: Photo; b: Photo }) {
  const view = compareView(a, b)
  const [split, setSplit] = useState(0.5)
  const width = useRef(0)
  const [frameWidth, setFrameWidth] = useState(0)
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        if (width.current > 0) setSplit(clamp(e.nativeEvent.locationX / width.current))
      },
      onPanResponderMove: (e) => {
        if (width.current > 0) setSplit(clamp(e.nativeEvent.locationX / width.current))
      },
    }),
  ).current
  const percent = Math.round(split * 100)

  function onAction(event: AccessibilityActionEvent) {
    if (event.nativeEvent.actionName === 'increment') setSplit((s) => clamp(s + STEP))
    if (event.nativeEvent.actionName === 'decrement') setSplit((s) => clamp(s - STEP))
  }

  return (
    <Screen title="Compare" scroll={false}>
      <Text variant="headline">{view.between}</Text>
      <View style={styles.labels}>
        <Text tone="secondary">{view.beforeLabel}</Text>
        <Text tone="secondary">{view.afterLabel}</Text>
      </View>
      <View
        style={styles.frame}
        onLayout={(e: LayoutChangeEvent) => {
          width.current = e.nativeEvent.layout.width
          setFrameWidth(e.nativeEvent.layout.width)
        }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`Before and after, ${view.between}`}
        accessibilityValue={{ text: `${percent}% before` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={onAction}
        {...responder.panHandlers}
      >
        <Image
          source={{ uri: photoUri(view.after) }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
        <View style={[styles.before, { width: `${percent}%` }]}>
          <Image
            source={{ uri: photoUri(view.before) }}
            style={[styles.beforeImage, { width: frameWidth }]}
            resizeMode="cover"
          />
        </View>
        <View style={[styles.handle, { left: `${percent}%` }]} />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  labels: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  frame: { height: sizes.photoCompare, overflow: 'hidden', backgroundColor: colors.surface },
  before: { position: 'absolute', top: 0, bottom: 0, left: 0, overflow: 'hidden' },
  beforeImage: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  handle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: sizes.compareHandle,
    backgroundColor: colors.accent,
  },
})
