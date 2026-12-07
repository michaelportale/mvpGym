import type { Ref } from 'react'
import { StyleSheet, View, type ViewInstance } from 'react-native'
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg'
import { colors, radii, sizes, spacing, textStyles } from '../../theme/tokens.ts'
import type { CardView } from './friends-model.ts'

const W = sizes.shareCard
const PAD = spacing.lg
const TITLE = textStyles.headline.fontSize
const BODY = textStyles.secondary.fontSize
const SMALL = textStyles.caption.fontSize
const GAP = spacing.sm
/** Roughly how wide a system-font character is, as a share of the font size. */
const CHAR_WIDTH = 0.56

/** SVG text does not wrap: shorten a line that would run past the card's edge. */
function fitLine(text: string, size: number): string {
  const max = Math.floor((W - 2 * PAD) / (size * CHAR_WIDTH))
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * A training card drawn with react-native-svg: title, the main lifts' estimated 1-rep max, the
 * streak and pace, and recent bests. It scales to the width it is given; VoiceOver reads the
 * card's one label instead of the drawing. `ref` is the view Share captures as a picture.
 */
export function ShareCard({ view, ref }: { view: CardView; ref?: Ref<ViewInstance> }) {
  const rows: { text: string; size: number; tone: string; weight: '400' | '600' }[] = [
    { text: view.title, size: TITLE, tone: colors.text, weight: '600' },
    ...(view.lifts.length === 0
      ? [
          {
            text: 'No main lift logged yet',
            size: BODY,
            tone: colors.textSecondary,
            weight: '400' as const,
          },
        ]
      : view.lifts.map((l) => ({
          text: `${l.name}  ${l.value}`,
          size: BODY,
          tone: colors.text,
          weight: '600' as const,
        }))),
    { text: view.stats.join(' · '), size: BODY, tone: colors.accent, weight: '400' },
    ...view.prs.map((p) => ({
      text: p,
      size: SMALL,
      tone: colors.textSecondary,
      weight: '400' as const,
    })),
  ]
  let y = PAD
  const placed = rows.map((row, i) => {
    y += row.size + (i === 0 ? 0 : GAP)
    const at = y
    if (i === 0) y += GAP
    return { ...row, y: at, rule: i === 0 ? at + GAP : null }
  })
  const height = y + PAD
  return (
    <View
      ref={ref}
      collapsable={false}
      accessible
      accessibilityRole="image"
      accessibilityLabel={view.label}
      style={styles.wrap}
    >
      <Svg width="100%" viewBox={`0 0 ${W} ${height}`} style={{ aspectRatio: W / height }}>
        <Rect x={0} y={0} width={W} height={height} rx={radii.lg} fill={colors.surfaceRaised} />
        {placed.map((row, i) => (
          <SvgText
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional, top first
            key={i}
            x={PAD}
            y={row.y}
            fill={row.tone}
            fontSize={row.size}
            fontWeight={row.weight}
          >
            {fitLine(row.text, row.size)}
          </SvgText>
        ))}
        {placed[0]?.rule != null && (
          <Line
            x1={PAD}
            x2={W - PAD}
            y1={placed[0].rule}
            y2={placed[0].rule}
            stroke={colors.separator}
            strokeWidth={sizes.border}
          />
        )}
      </Svg>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { width: '100%' },
})
