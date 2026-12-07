import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { MIN_TARGET, spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Sheet, Tap, Text } from '../../ui/index.ts'
import { PhotoThumb } from '../body/PhotoThumb.tsx'
import { MAX_PHOTOS_PER_WORKOUT, photosOf } from '../body/photo-model.ts'
import { usePhotos } from '../body/use-photos.ts'
import { deviceNow } from '../train/clock.ts'
import { setName } from '../train/format.ts'
import { SetEditor } from '../train/SetEditor.tsx'
import {
  deleteSet,
  discardWorkout,
  editSet,
  type SetEdit,
  sessionView,
} from '../train/session-model.ts'
import { useSessionStore, useUnit } from '../train/use-train.ts'
import { workoutDetail } from './progress-model.ts'

const NOT_SAVED = 'Not saved. Your phone could not store that change. Try again.'
const REFUSED = {
  frozen: NOT_SAVED,
  failed: NOT_SAVED,
  gone: 'That set is gone. It was removed by a sync or an agent.',
  locked: 'The other side of this pair shares this value. Change that side first.',
  last_set: 'An exercise keeps its last set. Delete the workout to remove it all.',
} as const

/**
 * One past workout: when, how much, PRs, and each exercise's sets. Each set opens the set
 * editor to correct or delete it (S3: a finished workout can still be corrected); the whole
 * workout can be deleted. An open workout (one reopened by Undo finish) only links to Train.
 */
export function WorkoutDetailScreen({ workoutId }: { workoutId: string }) {
  const view = useView()
  const host = useHost()
  const nav = useNav()
  const unit = useUnit()
  const store = useSessionStore()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const detail = workoutDetail(view, workoutId, unit)
  if (detail === null)
    return (
      <Screen title="Workout">
        <Empty title="This workout was deleted." />
      </Screen>
    )
  const session = sessionView(view, workoutId, [], null, store)
  const target = (() => {
    for (const group of session?.groups ?? []) {
      const set = group.sets.find((s) => s.id === editing)
      if (set !== undefined) return { group, set }
    }
    return null
  })()
  const opts = () => ({ now: deviceNow(), store })
  const close = () => {
    setEditing(null)
    setError(null)
  }
  /** True when written; otherwise the reason shows in the editor and is announced. */
  function settle(result: { status: keyof typeof REFUSED | 'saved' }, label: string): boolean {
    if (result.status === 'saved') {
      announcer.success(label)
      close()
      return true
    }
    if (result.status === 'failed') haptics.play('write-failed')
    const message = REFUSED[result.status]
    announcer.failure(message)
    setError(message)
    return false
  }
  async function deleteWorkout() {
    const ok = await confirm({
      title: 'Delete this workout?',
      message: 'Its sets leave your history, PRs and progress. This cannot be undone.',
      confirmLabel: 'Delete workout',
      destructive: true,
    })
    if (!ok) return
    const result = discardWorkout(host.engine, workoutId, { store })
    if (result.status === 'failed') {
      haptics.play('write-failed')
      announcer.failure(NOT_SAVED)
      setError(NOT_SAVED)
      return
    }
    announcer.success('Workout deleted')
    nav.pop()
  }
  return (
    <Screen title={detail.title}>
      <Card>
        <ListRow title={detail.date} detail={detail.detail} detailLabel={detail.spokenDetail} />
        {detail.note !== null && <Text tone="secondary">{detail.note}</Text>}
        {detail.inProgress && (
          <>
            <Text tone="secondary" accessibilityLiveRegion="polite">
              In progress. Continue it in Train; it can be corrected here once it is finished.
            </Text>
            <Button title="Open Train" onPress={() => nav.switchTab('train')} />
          </>
        )}
      </Card>
      {detail.prList.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            PRs
          </Text>
          {detail.prList.map((pr) => (
            <Text key={pr}>{pr}</Text>
          ))}
        </Card>
      )}
      <PhotosCard workoutId={workoutId} />
      {detail.exercises.map((exercise) => (
        <Card key={exercise.exerciseId}>
          <Text variant="headline" accessibilityRole="header">
            {exercise.name}
          </Text>
          {exercise.sets.map((set, i) => {
            const setId = exercise.setIds[i] as string
            // An open workout is edited in its session, never here (no second editor on it).
            if (detail.inProgress)
              return (
                <View key={setId} style={styles.row}>
                  <Text variant="number" accessibilityLabel={exercise.spokenSets[i]}>
                    {set}
                  </Text>
                </View>
              )
            return (
              <Tap
                key={setId}
                style={styles.row}
                accessibilityLabel={`${exercise.spokenSets[i]}. Edit`}
                onPress={() => {
                  setError(null)
                  setEditing(setId)
                }}
              >
                <Text variant="number">{set}</Text>
              </Tap>
            )
          })}
        </Card>
      ))}
      {error !== null && editing === null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {!detail.inProgress && (
        <Button
          variant="destructive"
          title="Delete workout"
          accessibilityHint="Asks first. Removes this workout and all its sets."
          onPress={() => void deleteWorkout()}
        />
      )}
      <Sheet
        visible={target !== null && !detail.inProgress}
        title={target ? `${target.group.name}, ${setName(target.set)}` : 'Set'}
        onClose={close}
      >
        {target !== null && (
          <SetEditor
            key={target.set.id}
            set={target.set}
            targetRir={null}
            exercise={target.group.exercise}
            unit={unit}
            steppers={store.prefs().showSteppers}
            plates={() => null}
            message={error}
            history
            onChange={() => {}}
            onSave={(edit: SetEdit, label: string) =>
              settle(
                editSet(host.engine, target.set.id, edit, opts()),
                `${target.group.name}, ${setName(target.set)} ${label}`,
              )
            }
            onDelete={async () => {
              const ok = await confirm({
                title: 'Delete this set?',
                message: 'It leaves this workout, your PRs and progress.',
                confirmLabel: 'Delete set',
                destructive: true,
              })
              if (!ok) return
              settle(
                deleteSet(host.engine, target.set.id, opts()),
                `${target.group.name}, ${setName(target.set)} deleted`,
              )
            }}
          />
        )}
      </Sheet>
    </Screen>
  )
}

/** Up to six photos on this workout, kept on this phone only (D19). Tap one to delete it. */
function PhotosCard({ workoutId }: { workoutId: string }) {
  const { photos, add, remove } = usePhotos()
  const announcer = useAnnouncer()
  const [error, setError] = useState<string | null>(null)
  const mine = photosOf(photos, workoutId)
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Photos
      </Text>
      <Text variant="secondary" tone="secondary">
        Kept on this phone only. Never synced or shared.
      </Text>
      <View style={styles.grid}>
        {mine.map((photo, i) => (
          <PhotoThumb
            key={photo.id}
            photo={photo}
            label={`Photo ${i + 1}. Delete`}
            onPress={async () => {
              const ok = await confirm({
                title: 'Delete this photo?',
                message: 'It is removed from this phone and cannot be recovered.',
                confirmLabel: 'Delete',
                destructive: true,
              })
              if (!ok) return
              remove(photo.id)
              announcer.success('Photo deleted')
            }}
          />
        ))}
      </View>
      {mine.length < MAX_PHOTOS_PER_WORKOUT && (
        <Button
          variant="secondary"
          title="Add photo"
          onPress={async () => {
            const result = await add(workoutId)
            if (result.status === 'added') {
              setError(null)
              announcer.success('Photo added')
            } else if (result.status !== 'cancelled') {
              const message =
                result.status === 'refused' ? result.reason : 'The photo could not be added.'
              setError(message)
              announcer.failure(message)
            }
          }}
        />
      )}
      {error !== null && <Text tone="danger">{error}</Text>}
    </Card>
  )
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  row: { minHeight: MIN_TARGET, justifyContent: 'center' },
})
