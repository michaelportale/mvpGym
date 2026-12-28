import {
  type Exercise,
  MAX_ITEM_SETS,
  PYRAMID_PRESETS,
  type RoutineItem,
  ruleValue,
} from '@mvpgym/core'
import { useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { pyramidLoadLabel } from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useHoldLeave, useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  confirm,
  Empty,
  ListRow,
  Screen,
  Stepper,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import { loadText } from '../train/format.ts'
import { ReplacementSheet } from '../train/ReplacementSheet.tsx'
import {
  acceptPlanSwap,
  lookupOf,
  previewPlanSwap,
  trainingSettings,
  workoutsOf,
} from '../train/session-model.ts'
import { useUnit } from '../train/use-train.ts'
import {
  canSave,
  type ItemAction,
  type ItemDraft,
  isEdited,
  itemErrors,
  itemTargets,
  openDraft,
  PYRAMID_RULE_NOTE,
  RULE_NAMES,
  reduceItem,
  ruleOptions,
  saveItem,
} from './item-model.ts'
import { removeItem, routineOf } from './plan-model.ts'
import { createSubmitGuard } from './plan-sheet-model.ts'
import { stationChoices, stationName } from './stations-model.ts'

const PRESET_NAMES: Readonly<Record<(typeof PYRAMID_PRESETS)[number]['id'], string>> = {
  ascending: 'Ascending',
  descending: 'Descending',
  ascendingBackOff: 'Ascending, then a max set',
  flatThenMax: 'Flat, then a max set',
}

function seconds(value: number | null, fallback: string): string {
  return value === null ? fallback : `${value} s`
}

/** The routine item sheet: sets, reps, RIR, rest, progression, pyramid, intensifier, station. */
export function ItemScreen({ itemId }: { itemId: string }) {
  const view = useView()
  const routineId = view.read('routine_items', itemId)?.routineId
  const stored =
    typeof routineId === 'string'
      ? routineOf(view, routineId)?.items.find((item) => item.id === itemId)
      : undefined
  const exercise = stored === undefined ? undefined : lookupOf(view)(stored.exerciseId)
  if (stored === undefined || exercise === undefined)
    return (
      <Screen title="Exercise">
        <Empty title="This exercise is no longer in the routine." />
      </Screen>
    )
  // Replacing the exercise remounts the editor with a fresh draft.
  return (
    <ItemEditor key={`${itemId}:${stored.exerciseId}`} engineItem={stored} exercise={exercise} />
  )
}

function ItemEditor({ engineItem, exercise }: { engineItem: RoutineItem; exercise: Exercise }) {
  // The row as it was opened: what syncs in meanwhile is not an edit, and Save leaves it alone.
  const [opened] = useState(engineItem)
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  // Save reads the latest draft: fast typing then Save loses nothing.
  const [draft, setDraft, latestDraft] = useLatest<ItemDraft>(() => openDraft(opened, unit))
  const [error, setError] = useState<string | null>(null)
  const [replacing, setReplacing] = useState(false)
  const workouts = workoutsOf(view)
  const ctx = {
    exercise,
    unit,
    workouts,
    burstRestSeconds: trainingSettings(view).burstRestSeconds,
  }
  const act = (action: ItemAction) => setDraft((d) => reduceItem(d, action, ctx))
  const item = draft.item
  const rule = item.progression
  const errors = itemErrors(draft)
  const rules = ruleOptions(draft, ctx)
  const stations = stationChoices(view, exercise.id)
  const currentStation = stationName(view, item.stationId)
  const edited = isEdited(opened, draft, unit)
  const targets = itemTargets(item, exercise, workouts)
  const restDefault =
    trainingSettings(view).restSeconds ?? ruleValue('rest-defaults', 'restSeconds')
  const restStep = ruleValue('rest-defaults', 'adjustSeconds')
  const stepRest = (value: number | null, delta: number) => {
    const next = (value ?? restDefault) + delta * restStep
    return next <= 0 ? null : next
  }

  // One for every way out, so a double tap neither asks twice nor leaves two screens.
  const leaving = useRef(createSubmitGuard())

  function leave(go: () => void) {
    leaving.current(async () => {
      const ok =
        !isEdited(opened, latestDraft(), unit) ||
        (await confirm({
          title: 'Discard changes?',
          message: `Your changes to ${exercise.name} are not saved.`,
          confirmLabel: 'Discard',
          destructive: true,
        }))
      if (ok) go()
      return ok
    })
  }
  useHoldLeave(leave)

  /** True once the screen is left. */
  function save(): boolean {
    const result = saveItem(host.engine, opened, latestDraft())
    if (result.status === 'saved' || result.status === 'unchanged') {
      if (result.status === 'saved') {
        haptics.play('saved')
        announcer.success(`${exercise.name} saved`)
      }
      nav.pop()
      return true
    }
    const message =
      result.status === 'invalid'
        ? 'Fix the marked fields first.'
        : 'Could not save on this phone. Try again.'
    if (result.status === 'failed') haptics.play('write-failed')
    setError(message)
    announcer.failure(message)
    return false
  }

  /** C2 "Replace": a preview of the item with the new exercise; only Accept writes it. */
  async function replace(toId: string, stationId: string | null) {
    setReplacing(false)
    const preview = previewPlanSwap(view, engineItem.id, toId, stationId)
    if (preview === null) return
    const toName = lookupOf(view)(toId)?.name ?? 'the new exercise'
    const ok = await confirm({
      title: `Replace ${exercise.name}?`,
      message: `${toName} takes its place, keeping its sets, reps, rest and rule. ${
        preview.startLoad === null
          ? 'The weight starts empty next time.'
          : `Next time starts from ${loadText(preview.startLoad, unit, preview.startBasis)}.`
      }`,
      confirmLabel: 'Replace',
    })
    if (!ok) return
    if (acceptPlanSwap(host.engine, preview).status === 'saved')
      announcer.success(`${exercise.name} replaced by ${toName}`)
    else {
      haptics.play('write-failed')
      setError('Could not replace it on this phone. Try again.')
    }
  }

  async function remove(): Promise<boolean> {
    const ok = await confirm({
      title: `Remove ${exercise.name}?`,
      message: 'It leaves this routine. Past workouts keep it.',
      confirmLabel: 'Remove',
      destructive: true,
    })
    if (!ok) return false
    const result = removeItem(host.engine, engineItem.id)
    if (result.status === 'saved') {
      announcer.success(`${exercise.name} removed`)
      nav.pop()
      return true
    }
    haptics.play('write-failed')
    setError('Could not remove it on this phone. Try again.')
    return false
  }

  return (
    <Screen
      title={exercise.name}
      onBack={() => leave(nav.pop)}
      footer={
        <>
          {error !== null && (
            <Text tone="danger" accessibilityLiveRegion="polite">
              {error}
            </Text>
          )}
          <Button title="Save" disabled={!canSave(draft)} onPress={() => leaving.current(save)} />
        </>
      }
    >
      <Card>
        <Text accessibilityLabel={`Next session: ${targets.spoken}`}>
          Next session: {targets.text}
        </Text>
        {!item.pyramid && (
          <Stepper
            label="Sets"
            valueText={String(item.targetSets)}
            onIncrement={() => act({ type: 'sets', delta: 1 })}
            onDecrement={() => act({ type: 'sets', delta: -1 })}
          />
        )}
        {!item.pyramid && (
          <>
            <Stepper
              label="Fewest reps"
              valueText={String(item.reps.min)}
              onIncrement={() => act({ type: 'repsMin', delta: 1 })}
              onDecrement={() => act({ type: 'repsMin', delta: -1 })}
            />
            <Stepper
              label="Most reps"
              valueText={String(item.reps.max)}
              onIncrement={() => act({ type: 'repsMax', delta: 1 })}
              onDecrement={() => act({ type: 'repsMax', delta: -1 })}
            />
          </>
        )}
        <Stepper
          label="Target reps in reserve"
          valueText={item.targetRir === null ? 'not set' : String(item.targetRir)}
          onIncrement={() => act({ type: 'rir', value: (item.targetRir ?? -1) + 1 })}
          onDecrement={() =>
            act({
              type: 'rir',
              value: item.targetRir === null || item.targetRir === 0 ? null : item.targetRir - 1,
            })
          }
        />
        <Stepper
          label="Rest between sets"
          valueText={seconds(item.restSeconds, `default, ${restDefault} s`)}
          onIncrement={() => act({ type: 'rest', value: stepRest(item.restSeconds, 1) })}
          onDecrement={() => act({ type: 'rest', value: stepRest(item.restSeconds, -1) })}
        />
      </Card>

      <Card>
        <Text variant="headline" accessibilityRole="header">
          Progression
        </Text>
        {item.pyramid ? (
          <Text tone="secondary">{PYRAMID_RULE_NOTE}</Text>
        ) : (
          rules.map((kind) => (
            <ListRow
              key={kind}
              title={RULE_NAMES[kind]}
              selected={rule.kind === kind}
              onPress={() => act({ type: 'rule', kind })}
            />
          ))
        )}
        {rule.kind !== 'none' && (
          <>
            <TextField
              label={`Step (${rule.step.unit})`}
              value={draft.stepText}
              error={errors.step ?? null}
              keyboardType="decimal-pad"
              onChangeText={(text) => act({ type: 'step', text })}
            />
            {rule.kind === 'triple' && rule.maxSets !== null && (
              <Stepper
                label="Most sets before adding load"
                valueText={String(rule.maxSets)}
                onIncrement={() => act({ type: 'ceiling', delta: 1 })}
                onDecrement={() => act({ type: 'ceiling', delta: -1 })}
              />
            )}
            {rule.kind === 'greyskull' && (
              <Text tone="secondary">The last set is as many reps as possible (AMRAP).</Text>
            )}
            <ListRow
              title="Deload after misses"
              value={rule.deload === null ? 'Off' : 'On'}
              selected={rule.deload !== null}
              onPress={() => act({ type: 'deload', on: rule.deload === null })}
            />
            {rule.deload !== null && (
              <>
                <Stepper
                  label="Misses in a row"
                  valueText={String(rule.deload.afterMisses)}
                  onIncrement={() => act({ type: 'deloadMisses', delta: 1 })}
                  onDecrement={() => act({ type: 'deloadMisses', delta: -1 })}
                />
                <Stepper
                  label="Deload to"
                  valueText={`${Math.round(rule.deload.factor * 100)} percent`}
                  display={`${Math.round(rule.deload.factor * 100)}%`}
                  onIncrement={() => act({ type: 'deloadPercent', delta: 5 })}
                  onDecrement={() => act({ type: 'deloadPercent', delta: -5 })}
                />
              </>
            )}
          </>
        )}
      </Card>

      <Card>
        <ListRow
          title="Pyramid sets"
          value={item.pyramid ? 'On' : 'Off'}
          selected={item.pyramid !== null && item.pyramid !== undefined}
          onPress={() => act({ type: 'pyramid', on: !item.pyramid })}
        />
        {item.pyramid && (
          <>
            {PYRAMID_PRESETS.map((preset) => (
              <ListRow
                key={preset.id}
                title={PRESET_NAMES[preset.id]}
                detail={preset.reps.map((r) => (r === null ? 'max' : String(r))).join(' · ')}
                onPress={() => act({ type: 'preset', id: preset.id })}
              />
            ))}
            {item.pyramid.map((set, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: pyramid sets are positions, not rows
              <View key={index} style={styles.pyramidSet}>
                <Stepper
                  label={`Set ${index + 1} reps`}
                  valueText={set.reps === null ? 'as many as possible' : String(set.reps)}
                  display={set.reps === null ? 'max' : String(set.reps)}
                  onIncrement={() =>
                    act({ type: 'pyramidReps', index, reps: set.reps === null ? 1 : set.reps + 1 })
                  }
                  onDecrement={() =>
                    act({
                      type: 'pyramidReps',
                      index,
                      reps: set.reps === null || set.reps <= 1 ? null : set.reps - 1,
                    })
                  }
                />
                <TextField
                  label={pyramidLoadLabel(index, unit)}
                  value={draft.loadTexts[index] ?? ''}
                  keyboardType="decimal-pad"
                  onChangeText={(text) => act({ type: 'pyramidLoad', index, text })}
                />
                <Stepper
                  label={`Rest after set ${index + 1}`}
                  valueText={seconds(set.restSeconds, 'as the item')}
                  onIncrement={() =>
                    act({ type: 'pyramidRest', index, restSeconds: stepRest(set.restSeconds, 1) })
                  }
                  onDecrement={() =>
                    act({ type: 'pyramidRest', index, restSeconds: stepRest(set.restSeconds, -1) })
                  }
                />
                {item.pyramid !== null && item.pyramid !== undefined && item.pyramid.length > 1 && (
                  <Button
                    variant="secondary"
                    title="Remove set"
                    accessibilityLabel={`Remove set ${index + 1}`}
                    onPress={() => act({ type: 'pyramidRemove', index })}
                  />
                )}
              </View>
            ))}
            {errors.load !== undefined && <Text tone="danger">{errors.load}</Text>}
            {item.pyramid.length < MAX_ITEM_SETS && (
              <Button
                variant="secondary"
                title="Add set"
                onPress={() => act({ type: 'pyramidAdd' })}
              />
            )}
          </>
        )}
      </Card>

      <Card>
        <Text variant="headline" accessibilityRole="header">
          Intensifier
        </Text>
        <ListRow
          title="None"
          selected={!item.intensifier}
          onPress={() => act({ type: 'intensifier', kind: 'none' })}
        />
        <ListRow
          title="Drop-sets"
          selected={item.intensifier?.kind === 'drop'}
          onPress={() => act({ type: 'intensifier', kind: 'drop' })}
        />
        <ListRow
          title="Rest-pause"
          selected={item.intensifier?.kind === 'restPause'}
          onPress={() => act({ type: 'intensifier', kind: 'restPause' })}
        />
        {item.intensifier?.kind === 'drop' && (
          <>
            <Stepper
              label="Drops after each set"
              valueText={String(item.intensifier.count)}
              onIncrement={() => act({ type: 'dropCount', delta: 1 })}
              onDecrement={() => act({ type: 'dropCount', delta: -1 })}
            />
            <Stepper
              label="Each drop lighter by"
              valueText={`${item.intensifier.percent} percent`}
              display={`${item.intensifier.percent}%`}
              onIncrement={() => act({ type: 'dropPercent', delta: 5 })}
              onDecrement={() => act({ type: 'dropPercent', delta: -5 })}
            />
          </>
        )}
        {item.intensifier?.kind === 'restPause' && (
          <Stepper
            label="Total reps"
            valueText={String(item.intensifier.totalReps)}
            onIncrement={() => act({ type: 'restPauseReps', delta: 1 })}
            onDecrement={() => act({ type: 'restPauseReps', delta: -1 })}
          />
        )}
      </Card>

      <Card>
        <Text variant="headline" accessibilityRole="header">
          Station
        </Text>
        <ListRow
          title="Any"
          selected={item.stationId === null}
          onPress={() => act({ type: 'station', id: null })}
        />
        {stations.map((station) => (
          <ListRow
            key={station.id}
            title={station.name}
            detail={station.gymName === null ? undefined : `At ${station.gymName}`}
            selected={item.stationId === station.id}
            onPress={() => act({ type: 'station', id: station.id })}
          />
        ))}
        {item.stationId !== null && !stations.some((s) => s.id === item.stationId) && (
          <ListRow
            title={currentStation ?? 'Station'}
            detail={
              view.read('stations', item.stationId ?? '') === undefined
                ? 'Deleted; new sessions start without it'
                : 'No longer lists this exercise'
            }
            selected
          />
        )}
        {stations.length === 0 && (
          <Text tone="secondary">No station lists this exercise. Add one in Plan, Stations.</Text>
        )}
      </Card>

      <Card>
        <TextField
          label="Note (shown in the session)"
          defaultValue={item.note ?? ''}
          multiline
          onChangeText={(text) => act({ type: 'note', text })}
        />
      </Card>

      <Button
        variant="secondary"
        title="Replace exercise"
        disabled={edited}
        accessibilityHint={
          edited
            ? 'Save your changes first'
            : 'Shows exercises that work the same main muscle, with reasons'
        }
        onPress={() => setReplacing(true)}
      />
      <Button
        variant="destructive"
        title="Remove from routine"
        onPress={() => leaving.current(remove)}
      />
      <ReplacementSheet
        source={replacing ? { exerciseId: exercise.id, name: exercise.name } : null}
        onClose={() => setReplacing(false)}
        onPick={(toId, stationId) => void replace(toId, stationId)}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  pyramidSet: { gap: spacing.sm },
})
