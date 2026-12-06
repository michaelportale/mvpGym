import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { PhotoThumb } from '../body/PhotoThumb.tsx'
import { MAX_PHOTOS_PER_WORKOUT, photosOf } from '../body/photo-model.ts'
import { usePhotos } from '../body/use-photos.ts'
import { useUnit } from '../train/use-train.ts'
import { workoutDetail } from './progress-model.ts'

/** One past workout, read-only: when, how much, PRs, and each exercise's sets. */
export function WorkoutDetailScreen({ workoutId }: { workoutId: string }) {
  const view = useView()
  const unit = useUnit()
  const detail = workoutDetail(view, workoutId, unit)
  if (detail === null)
    return (
      <Screen title="Workout">
        <Empty title="This workout was deleted." />
      </Screen>
    )
  return (
    <Screen title={detail.title}>
      <Card>
        <ListRow title={detail.date} detail={detail.detail} detailLabel={detail.spokenDetail} />
        {detail.note !== null && <Text tone="secondary">{detail.note}</Text>}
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
          {exercise.sets.map((set, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: sets are listed in logged order
            <Text key={i} variant="number" accessibilityLabel={exercise.spokenSets[i]}>
              {set}
            </Text>
          ))}
        </Card>
      ))}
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
})
