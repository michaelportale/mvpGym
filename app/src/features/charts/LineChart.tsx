import { useState } from 'react'
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { colors, sizes, spacing } from '../../theme/tokens.ts'
import { Text } from '../../ui/index.ts'
import { chartGeometry, chartSummary } from './chart-model.ts'

const PAD = 8
const DOT = 3
const PR_DOT = 5
const LINE = 2

/**
 * A line chart of per-session values, oldest left. The PR session's dot is larger and ringed, and
 * the low and high values are written out; VoiceOver reads one summary sentence instead.
 */
export function LineChart({
  title,
  points,
  format,
}: {
  title: string
  points: readonly { value: number; date: string; pr: boolean }[]
  format: (value: number) => string
}) {
  const [width, setWidth] = useState(0)
  const height = sizes.chartHeight
  const geometry = width > 0 ? chartGeometry(points, { width, height, pad: PAD }) : null
  const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={chartSummary(title, points, format)}
      style={styles.wrap}
    >
      <View onLayout={onLayout} style={{ height }}>
        {geometry !== null && (
          <Svg width={width} height={height} accessible={false}>
            <Path d={geometry.path} stroke={colors.accent} strokeWidth={LINE} fill="none" />
            {geometry.dots.map((dot, i) => (
              <Circle
                // biome-ignore lint/suspicious/noArrayIndexKey: points are positional, oldest first
                key={i}
                cx={dot.x}
                cy={dot.y}
                r={dot.pr ? PR_DOT : DOT}
                fill={dot.pr ? colors.background : colors.accent}
                stroke={colors.accent}
                strokeWidth={LINE}
              />
            ))}
          </Svg>
        )}
      </View>
      {geometry !== null && (
        <View style={styles.scale}>
          <Text variant="caption" tone="secondary">
            Low {format(geometry.min)}
          </Text>
          <Text variant="caption" tone="secondary">
            High {format(geometry.max)} · ringed dot is the PR
          </Text>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  scale: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
})
