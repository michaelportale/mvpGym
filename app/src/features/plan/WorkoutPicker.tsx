import type { RowReader } from '@mvpgym/core'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { spacing } from '../../theme/tokens.ts'
import { Button, Chip, ListRow, Text, TextField, useLatest } from '../../ui/index.ts'
import { exerciseCountText, planRoutines } from './plan-model.ts'
import type { WorkoutChoice } from './plan-sheet-model.ts'
import { starterChoices } from './starter-model.ts'
import type { DayScope } from './week-model.ts'

export interface PickerScope {
  value: DayScope
  /** "Every Wednesday" */
  every: string
  /** "Just Wed 30 Dec"; null when the date has passed, so only every week is left. */
  just: string | null
  /** With no `just`: the first date it starts, "Mon 4 Jan". */
  starts: string | null
  onChange: (value: DayScope) => void
}

/**
 * Choosing a workout, as a sheet's content: yours, the starters, building one, or Rest. It only
 * reports the choice; `placeWorkout` makes what is not there yet and plans it in one write.
 */
export function WorkoutPicker({
  view,
  scope,
  allowRest,
  exclude = [],
  current = null,
  onPick,
  onBuild,
}: {
  /** Passed in, so a closing sheet can hold the list still while the choice is saved. */
  view: RowReader
  /** For a day in the fixed week; a loop and a set date have no scope to choose. */
  scope?: PickerScope
  allowRest: boolean
  /** Routines to leave out, such as those already in the loop. */
  exclude?: readonly string[]
  /** What is planned now, ticked. */
  current?: string | 'rest' | null
  onPick: (choice: WorkoutChoice) => void
  /** Build my own: the caller shows NameStep next. */
  onBuild: () => void
}) {
  const routines = planRoutines(view).filter((routine) => !exclude.includes(routine.id))
  const starters = starterChoices(view)
  return (
    <View style={styles.content}>
      {scope !== undefined && scope.just !== null && (
        <View style={styles.chips}>
          <Chip
            label={scope.every}
            selected={scope.value === 'every'}
            onPress={() => scope.onChange('every')}
          />
          <Chip
            label={scope.just}
            selected={scope.value === 'just'}
            onPress={() => scope.onChange('just')}
          />
        </View>
      )}
      {scope !== undefined && scope.just === null && (
        <Text variant="secondary" tone="secondary">
          {`${scope.every}, starting ${scope.starts}. This date has passed.`}
        </Text>
      )}
      {routines.length > 0 && (
        <Section title="Your routines">
          {routines.map((routine) => (
            <ListRow
              key={routine.id}
              title={routine.name}
              detail={exerciseCountText(routine.items.length)}
              selected={routine.id === current}
              onPress={() => onPick({ kind: 'routine', id: routine.id })}
            />
          ))}
        </Section>
      )}
      {starters.length > 0 && (
        <Section title="Starters">
          {starters.map((starter) => (
            <ListRow
              key={starter.id}
              title={starter.name}
              detail={exerciseCountText(starter.exerciseIds.length)}
              selected={false}
              accessibilityHint="Ready to train; you can change it later"
              onPress={() => onPick({ kind: 'starter', id: starter.id })}
            />
          ))}
        </Section>
      )}
      <Section title="Something else">
        <ListRow
          title="Build my own"
          detail="Name it, then add exercises"
          accessibilityHint="Asks for its name first"
          onPress={onBuild}
        />
        {allowRest && (
          <ListRow
            title="Rest"
            selected={current === 'rest'}
            onPress={() => onPick({ kind: 'rest' })}
          />
        )}
      </Section>
    </View>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View>
      <Text variant="secondary" tone="secondary" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  )
}

/** The longest name the server takes. */
const MAX_NAME = 80

/** Naming a new workout, as a sheet's content. The sheet shows why a name was refused. */
export function NameStep({
  submitTitle,
  onSubmit,
}: {
  submitTitle: string
  onSubmit: (name: string) => void
}) {
  const [name, setName, latestName] = useLatest('')
  const submit = () => onSubmit(latestName())
  return (
    <View style={styles.content}>
      <TextField
        label="Name"
        value={name}
        onChangeText={setName}
        maxLength={MAX_NAME}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      <Button title={submitTitle} onPress={submit} />
    </View>
  )
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg, paddingBottom: spacing.lg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
