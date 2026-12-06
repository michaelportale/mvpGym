import { Image, StyleSheet } from 'react-native'
import { colors, radii, sizes } from '../../theme/tokens.ts'
import { Tap } from '../../ui/index.ts'
import type { Photo } from './photo-store.ts'
import { photoUri } from './use-photos.ts'

/** A tappable photo thumbnail; selection is marked by an outline and spoken, never colour alone. */
export function PhotoThumb({
  photo,
  label,
  selected,
  onPress,
}: {
  photo: Photo
  label: string
  selected?: boolean
  onPress: () => void
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityRole="imagebutton"
      accessibilityState={selected === undefined ? {} : { selected }}
      style={[styles.thumb, selected === true && styles.selected]}
    >
      <Image source={{ uri: photoUri(photo) }} style={styles.image} accessible={false} />
    </Tap>
  )
}

const styles = StyleSheet.create({
  thumb: {
    width: sizes.photoThumb,
    height: sizes.photoThumb,
    borderRadius: radii.sm,
    overflow: 'hidden',
    borderWidth: sizes.compareHandle,
    borderColor: 'transparent',
  },
  selected: { borderColor: colors.accent },
  image: { width: '100%', height: '100%' },
})
