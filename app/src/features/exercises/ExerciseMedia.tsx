import type { Exercise } from '@gym-next/core'
import { useEffect, useMemo, useReducer, useRef } from 'react'
import { Animated, Image, StyleSheet, View } from 'react-native'
import { exerciseStillsLabel, STILLS_TOGGLE_HINT } from '../../a11y/labels.ts'
import { usePrefs } from '../../app-context.tsx'
import { durations, radii, sizes, timing } from '../../theme/tokens.ts'
import { Tap } from '../../ui/index.ts'
import { loadMedia, mediaInit, mediaReduce, mediaVisible } from './media-model.ts'
import { useStills } from './use-exercises.ts'

/**
 * The start and end stills, cross-fading about once a second (muted: plain images, no audio
 * session). Under Reduce Motion frame 0 shows still and a tap toggles. Nothing renders until both
 * frames load, and a failure removes the block without a spinner or dialog.
 */
export function ExerciseMedia({ exercise }: { exercise: Exercise }) {
  const stills = useStills()
  const { reduceMotion } = usePrefs()
  const [state, dispatch] = useReducer(mediaReduce, mediaInit(exercise, reduceMotion))
  const fade = useRef(new Animated.Value(0)).current
  // The detail screen re-reads the exercise on every render; load again only when it changes.
  const { id, source } = exercise
  const imagesKey = exercise.images.join('|')
  const media = useMemo(
    () => ({ id, source, images: imagesKey === '' ? [] : imagesKey.split('|') }),
    [id, source, imagesKey],
  )

  useEffect(() => {
    let live = true
    void loadMedia(stills, media).then((uris) => {
      if (live) dispatch(uris === null ? { type: 'failed' } : { type: 'loaded', uris })
    })
    return () => {
      live = false
    }
  }, [stills, media])

  useEffect(() => dispatch({ type: 'motion', reduce: reduceMotion }), [reduceMotion])

  useEffect(() => {
    if (!state.animating) return
    const timer = setInterval(() => dispatch({ type: 'tick' }), timing.stillFrame)
    return () => clearInterval(timer)
  }, [state.animating])

  useEffect(() => {
    Animated.timing(fade, {
      toValue: state.frame,
      duration: durations(reduceMotion).slow,
      useNativeDriver: true,
    }).start()
  }, [fade, state.frame, reduceMotion])

  if (!mediaVisible(state) || state.uris === null) return null
  const [first, second] = state.uris
  const failed = () => dispatch({ type: 'failed' })
  const frames = (
    <View style={styles.frame}>
      <Image source={{ uri: first }} style={styles.image} onError={failed} accessible={false} />
      {second !== undefined && (
        <Animated.Image
          source={{ uri: second }}
          style={[styles.image, styles.over, { opacity: fade }]}
          onError={failed}
          accessible={false}
        />
      )}
    </View>
  )
  const label = exerciseStillsLabel(exercise.name, state.frame)
  if (!state.reduceMotion)
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={label}>
        {frames}
      </View>
    )
  return (
    <Tap
      onPress={() => dispatch({ type: 'tap' })}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint={STILLS_TOGGLE_HINT}
    >
      {frames}
    </Tap>
  )
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    aspectRatio: sizes.stillAspectRatio,
    borderRadius: radii.md,
    overflow: 'hidden',
  },
  image: { width: '100%', height: '100%' },
  over: { position: 'absolute', top: 0, left: 0 },
})
