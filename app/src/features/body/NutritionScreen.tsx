import type { DayType } from '@gym-next/core'
import { NUTRIENT_FIELDS } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  Chip,
  confirm,
  ListRow,
  Screen,
  Sheet,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import { shortDate } from '../today/adjust-model.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId } from '../train/use-train.ts'
import {
  addSupplement,
  clearDay,
  DAY_TYPE_TEXT,
  type DayDraft,
  draftFor,
  last14,
  NUTRIENT_LABEL,
  type NutritionWrite,
  removeSupplement,
  saveDay,
  saveTargetEdit,
  supplementsFor,
  TARGET_FIELDS,
  targetDrafts,
  tickSupplement,
  todayCard,
  weekCard,
} from './nutrition-model.ts'

const DAY_TYPES: readonly DayType[] = ['training', 'rest']
const deps = { newId: newRowId }

/** Reports a write: success is announced, a refusal or failure is shown and announced. */
function useReport() {
  const announcer = useAnnouncer()
  const [error, setError] = useState<string | null>(null)
  return {
    error,
    report(result: NutritionWrite, done: string): boolean {
      if (result.status === 'saved') {
        setError(null)
        announcer.success(done)
        return true
      }
      const message =
        result.status === 'refused' ? result.reason : 'Not saved. Your phone could not store it.'
      setError(message)
      announcer.failure(message)
      return false
    },
  }
}

/** Nutrition (A10): today against targets, supplements, this week and the last 14 days. */
export function NutritionScreen() {
  const view = useView()
  const ctx = useHomeCtx()
  const [editing, setEditing] = useState<string | null>(null)
  const [targets, setTargets] = useState(false)
  const card = todayCard(view, ctx.today)
  return (
    <Screen title="Nutrition" sync>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Today · {card.typeText}
        </Text>
        {card.empty !== null && <Text tone="secondary">{card.empty}</Text>}
        {card.headline !== null && <Text variant="number">{card.headline}</Text>}
        {card.rows.map((row) => (
          <ListRow
            key={row.field}
            title={row.label}
            value={row.target === null ? row.value : `${row.value} ${row.target}`}
          />
        ))}
        <Button title={card.action} onPress={() => setEditing(ctx.today)} />
        <Button variant="secondary" title="Targets" onPress={() => setTargets(true)} />
      </Card>
      <SupplementsCard day={ctx.today} />
      <WeekCard today={ctx.today} />
      <HistoryCard today={ctx.today} onEdit={setEditing} />
      {editing !== null && (
        <DaySheet day={editing} today={ctx.today} onClose={() => setEditing(null)} />
      )}
      {targets && <TargetsSheet onClose={() => setTargets(false)} />}
    </Screen>
  )
}

function DaySheet({ day, today, onClose }: { day: string; today: string; onClose: () => void }) {
  const host = useHost()
  // Edits build on, and Save reads, the latest draft: fast typing then Save loses nothing.
  const [draft, setDraft, latestDraft] = useLatest<DayDraft>(() =>
    draftFor(host.engine.view(), day),
  )
  const { error, report } = useReport()
  return (
    <Sheet visible title={day === today ? 'Today' : shortDate(day)} onClose={onClose}>
      <View style={styles.chips}>
        {DAY_TYPES.map((type) => (
          <Chip
            key={type}
            label={DAY_TYPE_TEXT[type]}
            selected={draft.dayType === type}
            onPress={() => setDraft((d) => ({ ...d, dayType: type }))}
          />
        ))}
      </View>
      {NUTRIENT_FIELDS.map((field) => (
        <TextField
          key={field}
          label={field === 'kcal' ? 'Calories (kcal)' : `${NUTRIENT_LABEL[field]} (g)`}
          value={draft.fields[field]}
          onChangeText={(text) =>
            setDraft((d) => ({ ...d, fields: { ...d.fields, [field]: text } }))
          }
          keyboardType="decimal-pad"
        />
      ))}
      <TextField
        label="Note"
        value={draft.note}
        onChangeText={(note) => setDraft((d) => ({ ...d, note }))}
        maxLength={500}
        multiline
      />
      {error !== null && <Text tone="danger">{error}</Text>}
      <Button
        title="Save"
        onPress={() => {
          if (report(saveDay(host.engine, latestDraft(), { today }, deps), 'Day saved')) onClose()
        }}
      />
    </Sheet>
  )
}

function SupplementsCard({ day }: { day: string }) {
  const host = useHost()
  const view = useView()
  const [name, setName, latestName] = useLatest('')
  const [managing, setManaging] = useState(false)
  const { error, report } = useReport()
  const list = supplementsFor(view, day)
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Supplements today
      </Text>
      {list.length === 0 && <Text tone="secondary">No supplements on your list.</Text>}
      {list.map((s) => (
        <ListRow
          key={s.id}
          title={s.name}
          selected={s.taken}
          accessibilityHint={s.taken ? 'Marks it as not taken' : 'Marks it as taken'}
          onPress={() =>
            report(
              tickSupplement(host.engine, day, s.id, !s.taken, deps),
              s.taken ? `${s.name} not taken` : `${s.name} taken`,
            )
          }
        />
      ))}
      {managing ? (
        <>
          {list.map((s) => (
            <Button
              key={s.id}
              variant="destructive"
              title={`Remove ${s.name}`}
              onPress={async () => {
                const ok = await confirm({
                  title: `Remove ${s.name}?`,
                  message: 'Past days keep their ticks.',
                  confirmLabel: 'Remove',
                  destructive: true,
                })
                if (ok) report(removeSupplement(host.engine, s.id), `${s.name} removed`)
              }}
            />
          ))}
          <TextField label="New supplement" value={name} onChangeText={setName} />
          <Button
            title="Add"
            disabled={name.trim() === ''}
            onPress={() => {
              const typed = latestName()
              if (report(addSupplement(host.engine, typed, deps), `${typed.trim()} added`))
                setName('')
            }}
          />
          <Button variant="secondary" title="Done" onPress={() => setManaging(false)} />
        </>
      ) : (
        <Button variant="secondary" title="Edit list" onPress={() => setManaging(true)} />
      )}
      {error !== null && <Text tone="danger">{error}</Text>}
    </Card>
  )
}

function WeekCard({ today }: { today: string }) {
  const view = useView()
  const [weeksBack, setWeeksBack] = useState(0)
  const week = weekCard(view, { today, weeksBack })
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        {weeksBack === 0 ? 'This week' : 'Earlier week'}
      </Text>
      <Text variant="secondary" tone="secondary">
        {week.title} · {week.logged}
      </Text>
      {week.rows.map((row) => (
        <ListRow
          key={row.label}
          title={row.label}
          value={row.target === null ? row.value : `${row.value} ${row.target}`}
        />
      ))}
      <ListRow title="Protein target" value={week.protein} />
      <ListRow title="Weight" value={week.weighIn} />
      <View style={styles.chips}>
        <Button
          variant="secondary"
          title="Previous week"
          onPress={() => setWeeksBack(weeksBack + 1)}
        />
        {week.canGoForward && (
          <Button
            variant="secondary"
            title="Next week"
            onPress={() => setWeeksBack(weeksBack - 1)}
          />
        )}
      </View>
    </Card>
  )
}

function HistoryCard({ today, onEdit }: { today: string; onEdit: (day: string) => void }) {
  const host = useHost()
  const view = useView()
  const { error, report } = useReport()
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Last 14 days
      </Text>
      {last14(view, today).map((d) => (
        <View key={d.day}>
          <ListRow
            title={d.date}
            detail={d.summary}
            accessibilityHint={d.canClear ? 'Edit this day' : 'Log this day'}
            onPress={() => onEdit(d.day)}
          />
          {d.canClear && (
            <Button
              variant="secondary"
              title={`Clear ${d.date}`}
              onPress={async () => {
                const ok = await confirm({
                  title: `Clear ${d.date}?`,
                  message: 'Totals and note go; supplement ticks stay.',
                  confirmLabel: 'Clear',
                  destructive: true,
                })
                if (ok) report(clearDay(host.engine, d.day), `${d.date} cleared`)
              }}
            />
          )}
        </View>
      ))}
      {error !== null && <Text tone="danger">{error}</Text>}
    </Card>
  )
}

/** Mounted only while open, so its draft starts from the current targets each time. */
function TargetsSheet({ onClose }: { onClose: () => void }) {
  const host = useHost()
  // What this sheet last saw or wrote per field: an edit is compared with it, not with sync.
  const [, setOpened, latestOpened] = useLatest(() => targetDrafts(host.engine.view()))
  const [typed, setTyped, latestTyped] = useLatest(() => latestOpened())
  const { error, report } = useReport()
  return (
    <Sheet visible title="Targets" onClose={onClose}>
      {DAY_TYPES.map((type) => (
        <View key={type} style={styles.group}>
          <Text variant="secondary" tone="secondary" accessibilityRole="header">
            {DAY_TYPE_TEXT[type]}
          </Text>
          {TARGET_FIELDS.map((field) => (
            <TextField
              key={field}
              label={field === 'kcal' ? 'Calories (kcal)' : `${NUTRIENT_LABEL[field]} (g)`}
              value={typed[type][field]}
              placeholder="No target"
              keyboardType="decimal-pad"
              onChangeText={(text) =>
                setTyped((t) => ({ ...t, [type]: { ...t[type], [field]: text } }))
              }
              onEndEditing={() => {
                const now = latestTyped()
                const result = saveTargetEdit(host.engine, latestOpened(), now, type, field)
                if (result.status === 'unchanged') return
                if (report(result, 'Target saved'))
                  setOpened((o) => ({ ...o, [type]: { ...o[type], [field]: now[type][field] } }))
              }}
            />
          ))}
        </View>
      ))}
      {error !== null && <Text tone="danger">{error}</Text>}
      <Button title="Done" onPress={onClose} />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  group: { gap: spacing.sm },
})
