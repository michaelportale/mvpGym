import { useState } from 'react'
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native'
import Svg, { Circle, Line, Path } from 'react-native-svg'
import { colors, opacity, sizes, spacing } from '../../theme/tokens.ts'
import { Text } from '../../ui/index.ts'
import { type DayValue, trendGeometry } from './chart-model.ts'

const PAD = 8
const DOT = 3
const LINE = 2
const GOAL_DASH = '6 4'

/**
 * Dated readings as faint dots under a trend line, with an optional dashed goal level. The low,
 * high and goal values are written out; VoiceOver reads the one `summary` sentence instead.
 */
export function TrendChart({
  summary,
  dots,
  line,
  goal,
  format,
}: {
  summary: string
  dots: readonly DayValue[]
  line: readonly DayValue[]
  goal: number | null
  format: (value: number) => string
}) {
  const [width, setWidth] = useState(0)
  const height = sizes.chartHeight
  const geometry =
    width > 0 ? trendGeometry({ dots, line, goal }, { width, height, pad: PAD }) : null
  const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)
  const faint = line.length > 0
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={summary} style={styles.wrap}>
      <View onLayout={onLayout} style={{ height }}>
        {geometry !== null && (
          <Svg width={width} height={height} accessible={false}>
            {geometry.goalY !== null && (
              <Line
                x1={PAD}
                x2={width - PAD}
                y1={geometry.goalY}
                y2={geometry.goalY}
                stroke={colors.textSecondary}
                strokeWidth={LINE}
                strokeDasharray={GOAL_DASH}
              />
            )}
            {geometry.dots.map((dot, i) => (
              <Circle
                // biome-ignore lint/suspicious/noArrayIndexKey: readings are positional, oldest first
                key={i}
                cx={dot.x}
                cy={dot.y}
                r={DOT}
                fill={colors.accent}
                fillOpacity={faint ? opacity.chartDot : 1}
              />
            ))}
            {geometry.line !== null && (
              <Path d={geometry.line} stroke={colors.accent} strokeWidth={LINE} fill="none" />
            )}
          </Svg>
        )}
      </View>
      {geometry !== null && (
        <View style={styles.scale}>
          <Text variant="caption" tone="secondary">
            Low {format(geometry.min)}
          </Text>
          {goal !== null && (
            <Text variant="caption" tone="secondary">
              Dashed line: goal {format(goal)}
            </Text>
          )}
          <Text variant="caption" tone="secondary">
            High {format(geometry.max)}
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
