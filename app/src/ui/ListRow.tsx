import { StyleSheet, View } from 'react-native'
import { colors, MIN_TARGET, spacing } from '../theme/tokens.ts'
import { CheckIcon, ChevronRightIcon } from './icons.tsx'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface ListRowProps {
  title: string
  /** A second line under the title. */
  detail?: string
  /** Right-aligned value, e.g. "kg" or a count. */
  value?: string
  /** Shows a tick (not colour alone) and reports the selected state. */
  selected?: boolean
  /** Tappable rows show a chevron unless they are a choice (`selected` given). */
  onPress?: () => void
  accessibilityHint?: string
}

/** One VoiceOver stop per row: its label is the title, detail and value in order. */
export function ListRow({
  title,
  detail,
  value,
  selected,
  onPress,
  accessibilityHint,
}: ListRowProps) {
  const label = [title, detail, value].filter((part) => part !== undefined).join(', ')
  const body = (
    <>
      <View style={styles.text}>
        <Text variant="body">{title}</Text>
        {detail !== undefined && (
          <Text variant="secondary" tone="secondary">
            {detail}
          </Text>
        )}
      </View>
      {value !== undefined && (
        <Text variant="body" tone="secondary" style={styles.value}>
          {value}
        </Text>
      )}
      {selected === true && <CheckIcon color={colors.accent} />}
      {selected === undefined && onPress !== undefined && (
        <ChevronRightIcon color={colors.textSecondary} />
      )}
    </>
  )
  if (onPress === undefined)
    return (
      <View style={styles.row} accessible accessibilityLabel={label}>
        {body}
      </View>
    )
  return (
    <Tap
      onPress={onPress}
      style={styles.row}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={selected === undefined ? undefined : { selected }}
    >
      {body}
    </Tap>
  )
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  text: { flex: 1, gap: spacing.xxs },
  value: { flexShrink: 1, textAlign: 'right' },
})
