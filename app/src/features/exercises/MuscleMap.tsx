import type { Exercise, Muscle } from '@gym-next/core'
import { StyleSheet, View } from 'react-native'
import Svg, { Ellipse, Rect } from 'react-native-svg'
import { colors, opacity, sizes, spacing } from '../../theme/tokens.ts'
import { Text } from '../../ui/index.ts'
import {
  BODY_SHAPES,
  loadMapSummary,
  MAP_VIEWBOX,
  MUSCLE_REGIONS,
  muscleMapSummary,
  muscleShades,
  type Shape,
} from './muscle-map-model.ts'

function ShapeView({
  shape,
  fill,
  fillOpacity,
}: {
  shape: Shape
  fill: string
  fillOpacity?: number
}) {
  return shape.kind === 'ellipse' ? (
    <Ellipse
      cx={shape.cx}
      cy={shape.cy}
      rx={shape.rx}
      ry={shape.ry}
      fill={fill}
      fillOpacity={fillOpacity}
    />
  ) : (
    <Rect
      x={shape.x}
      y={shape.y}
      width={shape.width}
      height={shape.height}
      rx={shape.r}
      fill={fill}
      fillOpacity={fillOpacity}
    />
  )
}

/** Front and back figures with the exercise's main muscles bright and the others faded. */
export function MuscleMap({ exercise }: { exercise: Pick<Exercise, 'primary' | 'secondary'> }) {
  const shades = muscleShades(exercise)
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={muscleMapSummary(exercise)}
      style={styles.wrap}
    >
      <Svg width="100%" height={sizes.muscleMapHeight} viewBox={MAP_VIEWBOX} accessible={false}>
        {BODY_SHAPES.map((shape, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered
          <ShapeView key={`body-${i}`} shape={shape} fill={colors.surfaceRaised} />
        ))}
        {MUSCLE_REGIONS.map((region, i) => {
          const shade = shades.get(region.muscle)
          if (shade === undefined) return null
          return (
            <ShapeView
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered
              key={`muscle-${i}`}
              shape={region.shape}
              fill={colors.accent}
              fillOpacity={shade === 'primary' ? undefined : opacity.secondaryMuscle}
            />
          )
        })}
      </Svg>
      <View style={styles.labels}>
        <Text variant="caption" tone="secondary">
          Front
        </Text>
        <Text variant="caption" tone="secondary">
          Back
        </Text>
      </View>
      <Text variant="caption" tone="secondary">
        Bright: main muscles. Faded: also worked.
      </Text>
    </View>
  )
}

/**
 * §8 muscle-load view: each muscle shaded by its share of the last 7 days' fractional sets (core
 * muscleShades). Not interactive; VoiceOver reads it as one image with a summary sentence.
 */
export function LoadMap({ shades }: { shades: Partial<Record<Muscle, number>> }) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={loadMapSummary(shades)}
      style={styles.wrap}
    >
      <Svg width="100%" height={sizes.muscleMapHeight} viewBox={MAP_VIEWBOX} accessible={false}>
        {BODY_SHAPES.map((shape, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered
          <ShapeView key={`body-${i}`} shape={shape} fill={colors.surfaceRaised} />
        ))}
        {MUSCLE_REGIONS.map((region, i) => {
          const shade = shades[region.muscle] ?? 0
          if (shade <= 0) return null
          return (
            <ShapeView
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered
              key={`muscle-${i}`}
              shape={region.shape}
              fill={colors.accent}
              fillOpacity={opacity.loadMuscleMin + (1 - opacity.loadMuscleMin) * shade}
            />
          )
        })}
      </Svg>
      <View style={styles.labels}>
        <Text variant="caption" tone="secondary">
          Front
        </Text>
        <Text variant="caption" tone="secondary">
          Back
        </Text>
      </View>
      <Text variant="caption" tone="secondary">
        Brighter: more sets in the last 7 days (estimates).
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  labels: { flexDirection: 'row', justifyContent: 'space-around' },
})
