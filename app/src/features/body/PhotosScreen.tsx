import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import { CompareScreen } from './CompareScreen.tsx'
import { PhotoThumb } from './PhotoThumb.tsx'
import { gallery, orphanPhotos } from './photo-model.ts'
import { usePhotos } from './use-photos.ts'

/**
 * Progress photos (B6, D19): every photo on this phone, newest first, grouped by date. Pick two to
 * compare. Photos are never synced or uploaded; add them from a finished workout.
 */
export function PhotosScreen() {
  const view = useView()
  const nav = useNav()
  const { photos, remove } = usePhotos()
  const [picked, setPicked] = useState<string[]>([])
  const groups = gallery(view, photos)
  const orphans = orphanPhotos(view, photos)
  const live = new Set([...groups.flatMap((g) => g.photos), ...orphans].map((p) => p.id))
  const chosen = picked.filter((id) => live.has(id))
  const byId = new Map(photos.map((p) => [p.id, p]))

  function toggle(id: string) {
    setPicked(chosen.includes(id) ? chosen.filter((p) => p !== id) : [...chosen, id].slice(-2))
  }

  if (groups.length === 0 && orphans.length === 0)
    return (
      <Screen title="Photos">
        <Empty
          title="No photos yet"
          message="Open a finished workout in History and add a photo. Photos stay on this phone."
        />
      </Screen>
    )

  const [first, second] = chosen.map((id) => byId.get(id))
  return (
    <Screen title="Photos">
      <Text tone="secondary">Photos stay on this phone. Pick two to compare.</Text>
      {groups.map((group) => (
        <Card key={group.day}>
          <Text variant="headline" accessibilityRole="header">
            {group.date}
          </Text>
          <View style={styles.grid}>
            {group.photos.map((photo, i) => (
              <PhotoThumb
                key={photo.id}
                photo={photo}
                label={`Photo ${i + 1}, ${group.date}`}
                selected={chosen.includes(photo.id)}
                onPress={() => toggle(photo.id)}
              />
            ))}
          </View>
        </Card>
      ))}
      {orphans.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Photos without a workout
          </Text>
          <Text tone="secondary">Their workout was deleted. Pick them to delete them too.</Text>
          <View style={styles.grid}>
            {orphans.map((photo, i) => (
              <PhotoThumb
                key={photo.id}
                photo={photo}
                label={`Photo ${i + 1} without a workout`}
                selected={chosen.includes(photo.id)}
                onPress={() => toggle(photo.id)}
              />
            ))}
          </View>
        </Card>
      )}
      {first !== undefined && second !== undefined && (
        <Button title="Compare" onPress={() => nav.push(<CompareScreen a={first} b={second} />)} />
      )}
      {chosen.length > 0 && (
        <Button
          variant="destructive"
          title={chosen.length === 1 ? 'Delete photo' : 'Delete 2 photos'}
          onPress={async () => {
            const ok = await confirm({
              title: chosen.length === 1 ? 'Delete this photo?' : 'Delete these photos?',
              message: 'They are removed from this phone and cannot be recovered.',
              confirmLabel: 'Delete',
              destructive: true,
            })
            if (!ok) return
            try {
              for (const id of chosen) remove(id)
            } finally {
              setPicked([])
            }
          }}
        />
      )}
    </Screen>
  )
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
