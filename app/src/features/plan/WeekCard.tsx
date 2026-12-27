import { useState } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { weekDayLabel } from '../../a11y/labels.ts'
import { useView } from '../../app-context.tsx'
import {
  colors,
  MIN_TARGET,
  STACK_FONT_SCALE,
  sizes,
  spacing,
  textStyles,
} from '../../theme/tokens.ts'
import { CheckIcon, ChevronRightIcon, Chip, PlusIcon, Tap, Text } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { DaySheet } from './DaySheet.tsx'
import { exerciseCountText } from './plan-model.ts'
import { type DaySheetState, openDay } from './plan-sheet-model.ts'
import { longDayLabel } from './schedule-model.ts'
import { planWeek, rowOpens, stateText, type WeekDay, weekdayHolds } from './week-model.ts'

/** The fixed week: seven dated days, this week or next. Tapping one opens it, or fills it. */
export function WeekCard() {
  const view = useView()
  const ctx = useHomeCtx()
  const [which, setWhich] = useState<0 | 1>(0)
  const [sheet, setSheet] = useState<DaySheetState | null>(null)
  const week = planWeek(view, ctx, which)
  if (week === null) return null
  return (
    <>
      <View style={styles.chips}>
        <Chip label="This week" selected={which === 0} onPress={() => setWhich(0)} />
        <Chip label="Next week" selected={which === 1} onPress={() => setWhich(1)} />
      </View>
      <View>
        {week.days.map((day) => (
          <DayRow
            key={day.date}
            day={day}
            opens={rowOpens(day, weekdayHolds(view, day.date))}
            name={week.empty ? 'Add workout' : day.name}
            onPress={() => setSheet(openDay(day))}
          />
        ))}
      </View>
      <DaySheet
        sheet={sheet}
        onSheet={(update) => setSheet((s) => (s === null ? null : update(s)))}
        onWeek={setWhich}
      />
    </>
  )
}

function DayRow({
  day,
  opens,
  name,
  onPress,
}: {
  day: WeekDay
  opens: ReturnType<typeof rowOpens>
  name: string
  onPress: () => void
}) {
  const { fontScale } = useWindowDimensions()
  const stacked = fontScale >= STACK_FONT_SCALE
  const exercises = day.routineId === null ? null : exerciseCountText(day.count)
  const label = (
    <Text
      variant="secondary"
      tone={day.isToday ? 'accent' : 'secondary'}
      style={
        !stacked && {
          minWidth: sizes.dayColumn * Math.min(fontScale, textStyles.secondary.maxScale),
        }
      }
    >
      {day.label}
    </Text>
  )
  const state = day.state !== null && (
    <View style={styles.state}>
      {day.state === 'done' && <CheckIcon color={colors.accentDone} />}
      <Text variant="secondary" tone={day.isToday ? 'accent' : 'secondary'}>
        {stateText(day)}
      </Text>
    </View>
  )
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={weekDayLabel({
        date: longDayLabel(day.date),
        name,
        exercises,
        today: day.isToday,
        done: day.done,
        changed: day.changed,
      })}
      accessibilityHint={opens.hint}
      style={styles.row}
    >
      {!stacked && label}
      <View style={styles.text}>
        {stacked && (
          <View style={styles.stackedTop}>
            {label}
            {state}
          </View>
        )}
        <Text tone={day.routineId === null ? 'secondary' : 'primary'}>{name}</Text>
        {exercises !== null && (
          <Text variant="caption" tone="secondary">
            {exercises}
          </Text>
        )}
      </View>
      {!stacked && state}
      {opens.adds ? (
        <PlusIcon color={colors.accent} />
      ) : (
        <ChevronRightIcon color={colors.textSecondary} />
      )}
    </Tap>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  row: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  text: { flex: 1 },
  stackedTop: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md },
  state: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
})
