import type { RuleId } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { colors, radii, sizes, spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, ListRow, Screen, Text } from '../../ui/index.ts'
import { MeasurementsScreen } from '../body/MeasurementsScreen.tsx'
import { NutritionScreen } from '../body/NutritionScreen.tsx'
import { PhotosScreen } from '../body/PhotosScreen.tsx'
import { WeighInsScreen } from '../body/WeighInsScreen.tsx'
import { CardioScreen } from '../cardio/CardioScreen.tsx'
import { TrendChart } from '../charts/TrendChart.tsx'
import { ExerciseDetailScreen } from '../exercises/ExerciseDetailScreen.tsx'
import { chartValueText } from '../exercises/exercise-detail-model.ts'
import { LoadScreen } from '../load/LoadScreen.tsx'
import { useHomeCtx } from '../today/use-today.ts'
import { WeighInCard } from '../today/WeighInCard.tsx'
import { HistoryScreen } from './HistoryScreen.tsx'
import {
  type BodySection,
  createProgressModel,
  DEFAULT_RANGE,
  type ProgressView,
  RANGE_WORDS,
  RANGES,
  type Range,
  VOLUME_TOP,
  type VolumeSection,
} from './progress-model.ts'
import { WorkoutDetailScreen } from './WorkoutDetailScreen.tsx'

/**
 * Progress (A8): body weight with its 7-day line, strength trend, your lifts, recent workouts,
 * weekly volume against the plan and muscle balance. Every figure is written out as text; the
 * charts and bars only repeat it.
 */
export function ProgressScreen() {
  const view = useView()
  const ctx = useHomeCtx()
  const [model] = useState(createProgressModel)
  const [range, setRange] = useState<Range>(DEFAULT_RANGE)
  const [weeksBack, setWeeksBack] = useState(0)
  const [why, setWhy] = useState<RuleId | null>(null)
  const progress = model.build(view, { ...ctx, range, weeksBack })
  return (
    <Screen title="Progress" sync squawk="Progress">
      <BodyCard body={progress.body} range={range} onRange={setRange} />
      <BodyLinksCard />
      <StrengthCard strength={progress.strength} onWhy={() => setWhy('e1rm-formula')} />
      <LiftsCard lifts={progress.lifts} />
      <HistoryCard history={progress.history} />
      <VolumeCard
        volume={progress.volume}
        onWeek={setWeeksBack}
        onWhy={() => setWhy('coverage-counting')}
      />
      <BalanceCard balance={progress.balance} onWhy={setWhy} />
      <WhyThisSheet id={why} onClose={() => setWhy(null)} />
    </Screen>
  )
}

function Header({ title }: { title: string }) {
  return (
    <Text variant="headline" accessibilityRole="header">
      {title}
    </Text>
  )
}

function BodyCard({
  body,
  range,
  onRange,
}: {
  body: BodySection
  range: Range
  onRange: (range: Range) => void
}) {
  const ctx = useHomeCtx()
  return (
    <>
      <WeighInCard ctx={ctx} />
      <Card>
        <Header title="Body weight" />
        <View style={styles.chips}>
          {RANGES.map((r) => (
            <Chip
              key={r}
              label={r}
              accessibilityLabel={RANGE_WORDS[r]}
              selected={r === range}
              onPress={() => onRange(r)}
            />
          ))}
        </View>
        {body.dots.length === 0 ? (
          <Text tone="secondary">No weigh-ins in this range.</Text>
        ) : (
          <TrendChart
            summary={body.summary}
            dots={body.dots}
            line={body.line}
            goal={body.goal}
            format={(value) => chartValueText(value, body.unit)}
          />
        )}
        {body.needMore !== null && <Text tone="secondary">{body.needMore}</Text>}
        {body.goalText !== null && <Text>{body.goalText}</Text>}
        {body.changes.map((change) => (
          <ListRow key={change.label} title={change.label} value={change.value} />
        ))}
        {body.line.length > 0 && (
          <Text variant="caption" tone="secondary">
            Why this? {body.why}
          </Text>
        )}
        {body.last7.length > 0 && (
          <>
            <Text variant="secondary" tone="secondary" accessibilityRole="header">
              Last weigh-ins
            </Text>
            {body.last7.map((w) => (
              <ListRow
                key={w.day}
                title={w.date}
                value={w.value}
                {...(w.health ? { detail: 'From Apple Health' } : {})}
              />
            ))}
          </>
        )}
      </Card>
    </>
  )
}

/** Body (A6, A10, photos): each opens its own screen. */
function BodyLinksCard() {
  const nav = useNav()
  return (
    <Card>
      <Header title="Body" />
      <ListRow title="Cardio" onPress={() => nav.push(<CardioScreen />)} />
      <ListRow title="Training load" onPress={() => nav.push(<LoadScreen />)} />
      <ListRow title="Weigh-ins" onPress={() => nav.push(<WeighInsScreen />)} />
      <ListRow title="Nutrition" onPress={() => nav.push(<NutritionScreen />)} />
      <ListRow title="Measurements" onPress={() => nav.push(<MeasurementsScreen />)} />
      <ListRow
        title="Photos"
        detail="On this phone only"
        onPress={() => nav.push(<PhotosScreen />)}
      />
    </Card>
  )
}

function StrengthCard({
  strength,
  onWhy,
}: {
  strength: ProgressView['strength']
  onWhy: () => void
}) {
  if (strength.length === 0) return null
  return (
    <Card>
      <Header title="Strength trend" />
      <Text variant="secondary" tone="secondary">
        Estimated 1-rep max, last 8 weeks
      </Text>
      {strength.map((row) => (
        <ListRow key={row.exerciseId} title={row.name} detail={row.change} value={row.current} />
      ))}
      <WhyLink
        title="Why this?"
        onPress={onWhy}
        accessibilityLabel="Why this? Estimated 1-rep max"
      />
    </Card>
  )
}

function LiftsCard({ lifts }: { lifts: ProgressView['lifts'] }) {
  const nav = useNav()
  return (
    <Card>
      <Header title="Your lifts" />
      {lifts.length === 0 ? (
        <Text tone="secondary">Finish a workout and your lifts show here.</Text>
      ) : (
        lifts.map((lift) => (
          <ListRow
            key={lift.exerciseId}
            title={lift.name}
            detail={lift.best}
            accessibilityHint="Opens the exercise and its history"
            onPress={() => nav.push(<ExerciseDetailScreen exerciseId={lift.exerciseId} />)}
          />
        ))
      )}
    </Card>
  )
}

function HistoryCard({ history }: { history: ProgressView['history'] }) {
  const nav = useNav()
  return (
    <Card>
      <Header title="History" />
      {history.total === 0 ? (
        <Text tone="secondary">No finished workouts yet.</Text>
      ) : (
        history.recent.map((w) => (
          <ListRow
            key={w.id}
            title={w.title}
            detail={`${w.date} · ${w.detail}`}
            detailLabel={`${w.date}, ${w.spokenDetail}`}
            {...(w.prs === null ? {} : { value: w.prs })}
            onPress={() => nav.push(<WorkoutDetailScreen workoutId={w.id} />)}
          />
        ))
      )}
      {history.total > history.recent.length && (
        <Button
          variant="secondary"
          title={`All ${history.total} workouts`}
          onPress={() => nav.push(<HistoryScreen />)}
        />
      )}
    </Card>
  )
}

/** A filled track: decoration only, the row's text carries the figure. */
function Bar({ fill }: { fill: number }) {
  return (
    <View style={styles.track} accessible={false}>
      <View style={[styles.fill, { width: `${Math.round(fill * 100)}%` }]} />
    </View>
  )
}

function VolumeCard({
  volume,
  onWeek,
  onWhy,
}: {
  volume: VolumeSection
  onWeek: (weeksBack: number) => void
  onWhy: () => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? volume.rows : volume.rows.slice(0, VOLUME_TOP)
  return (
    <Card>
      <Header title="Weekly sets" />
      <Text variant="secondary" tone="secondary">
        {volume.title}
      </Text>
      {volume.empty !== null && <Text tone="secondary">{volume.empty}</Text>}
      {shown.map((row) => {
        const parts = [row.label, row.done, row.planned, row.percent].filter((p) => p !== null)
        return (
          <View
            key={row.muscle}
            style={styles.statRow}
            accessible
            accessibilityLabel={parts.join(', ')}
          >
            <View style={styles.statLine}>
              <Text style={styles.statLabel}>{row.label}</Text>
              <Text variant="number">
                {row.planned === null ? row.done : `${row.done} of ${row.planned} · ${row.percent}`}
              </Text>
            </View>
            {row.fill !== null && <Bar fill={row.fill} />}
          </View>
        )
      })}
      {volume.rows.length > VOLUME_TOP && (
        <Button
          variant="secondary"
          title={all ? 'Show fewer' : `Show ${volume.rows.length - VOLUME_TOP} more`}
          onPress={() => setAll(!all)}
        />
      )}
      <View style={styles.weekNav}>
        {volume.canGoBack && (
          <Button
            variant="secondary"
            title="Previous week"
            onPress={() => onWeek(volume.weeksBack + 1)}
          />
        )}
        {volume.canGoForward && (
          <Button
            variant="secondary"
            title="Next week"
            onPress={() => onWeek(volume.weeksBack - 1)}
          />
        )}
      </View>
      <WhyLink title="How sets are counted" onPress={onWhy} />
    </Card>
  )
}

function RatioList({
  ratios,
  onWhy,
}: {
  ratios: ProgressView['balance']['ratios']
  onWhy: (id: RuleId) => void
}) {
  return (
    <>
      {ratios.map((ratio) => (
        <View key={ratio.id} style={styles.statRow}>
          <View
            accessible
            accessibilityLabel={`${ratio.spoken} Based on ${ratio.basis}.`}
            style={styles.ratioText}
          >
            <View style={styles.statLine}>
              <Text style={styles.statLabel}>{ratio.title}</Text>
              <Text variant="number">
                {ratio.value} · {ratio.band}
              </Text>
            </View>
            <Text variant="secondary" tone="secondary">
              {ratio.text}
            </Text>
            <Text variant="caption" tone="secondary">
              {ratio.basis}
            </Text>
          </View>
          <WhyLink
            title={ratio.banded ? 'Why this range?' : 'Why no range?'}
            accessibilityLabel={`Why? ${ratio.spoken}`}
            onPress={() => onWhy(ratio.rule)}
          />
        </View>
      ))}
      <WhyLink title="How lifts are matched" onPress={() => onWhy('structural-balance')} />
    </>
  )
}

const RATIOS_SUBTITLE = 'Best estimated 1-rep maxes on matching lifts, last 12 weeks'

/**
 * Strength balance leads when a ratio has a range; otherwise the share-of-sets view leads and any
 * range-less (overhead press) ratios follow it.
 */
function BalanceCard({
  balance,
  onWhy,
}: {
  balance: ProgressView['balance']
  onWhy: (id: RuleId) => void
}) {
  if (balance.lead === 'ratios') {
    return (
      <Card>
        <Header title="Strength balance" />
        <Text variant="secondary" tone="secondary">
          {RATIOS_SUBTITLE}
        </Text>
        <RatioList ratios={balance.ratios} onWhy={onWhy} />
      </Card>
    )
  }
  return (
    <Card>
      <Header title="Muscle balance" />
      <Text variant="secondary" tone="secondary">
        Share of your working sets, last 4 weeks
      </Text>
      {balance.empty !== null && <Text tone="secondary">{balance.empty}</Text>}
      {balance.rows.map((row) => (
        <View
          key={row.muscle}
          style={styles.statRow}
          accessible
          accessibilityLabel={`${row.label}, ${row.share}, ${row.sets}`}
        >
          <View style={styles.statLine}>
            <Text style={styles.statLabel}>{row.label}</Text>
            <Text variant="number">
              {row.share} · {row.sets}
            </Text>
          </View>
          <Bar fill={row.fill} />
        </View>
      ))}
      {balance.rows.length > 0 && (
        <WhyLink title="How sets are counted" onPress={() => onWhy('coverage-counting')} />
      )}
      {balance.ratios.length > 0 && (
        <>
          <Header title="Strength ratios" />
          <Text variant="secondary" tone="secondary">
            {RATIOS_SUBTITLE}
          </Text>
          <RatioList ratios={balance.ratios} onWhy={onWhy} />
        </>
      )}
    </Card>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  statRow: { gap: spacing.xs, paddingVertical: spacing.xs },
  statLine: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  statLabel: { flex: 1 },
  ratioText: { gap: spacing.xs },
  track: {
    height: sizes.bar,
    borderRadius: radii.pill,
    backgroundColor: colors.separator,
    overflow: 'hidden',
  },
  fill: { height: sizes.bar, backgroundColor: colors.accent },
  weekNav: { gap: spacing.sm },
})
