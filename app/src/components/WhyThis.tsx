// The Why? sheet (session spec S11): the register entry's claim, reason, source or plain label,
// for a cited entry how the app sets its exact numbers, strength and (when known) population,
// always closing with the not-medical-advice line. The text comes from core's whyThis, so every
// number shown has a register entry.
import { type RuleId, whyThis } from '@gym-next/core'
import { StyleSheet, View } from 'react-native'
import { spacing } from '../theme/tokens.ts'
import { Button, Sheet, Tap, Text } from '../ui/index.ts'

/** The entry's lines, in reading order. */
export function WhyThisBody({ id }: { id: RuleId }) {
  const why = whyThis(id)
  return (
    <View style={styles.body}>
      <Text variant="headline">{why.claim}</Text>
      <Text>{why.reason}</Text>
      {why.sourceLine !== null && (
        <Text variant="secondary" tone="secondary">
          {why.sourceLine}
        </Text>
      )}
      {why.numbersLine !== null && (
        <Text variant="secondary" tone="secondary">
          {why.numbersLine}
        </Text>
      )}
      <Text variant="secondary" tone="secondary">
        Strength of evidence: {why.strength}
      </Text>
      {why.population !== null && (
        <Text variant="secondary" tone="secondary">
          Studied in: {why.population}
        </Text>
      )}
      <Text variant="caption" tone="secondary">
        {why.closing}
      </Text>
    </View>
  )
}

/** A sheet over the screen for one entry; `id` null hides it. */
export function WhyThisSheet({ id, onClose }: { id: RuleId | null; onClose: () => void }) {
  return (
    <Sheet visible={id !== null} title="Why this?" onClose={onClose}>
      {id !== null && <WhyThisBody id={id} />}
    </Sheet>
  )
}

/** The same body inside another sheet (the set editor), with a Back to what was being typed. */
export function WhyThisInline({ id, onBack }: { id: RuleId; onBack: () => void }) {
  return (
    <View style={styles.body}>
      <WhyThisBody id={id} />
      <Button variant="secondary" title="Back" onPress={onBack} />
    </View>
  )
}

/** A quiet text link that opens a Why? ("About rest times"). */
export function WhyLink({
  title,
  onPress,
  accessibilityLabel,
}: {
  title: string
  onPress: () => void
  /** Spoken instead of the title when it is ambiguous in a list ("Why? Bench Press"). */
  accessibilityLabel?: string
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint="Explains this number"
      style={styles.link}
    >
      <Text variant="secondary" tone="accent">
        {title}
      </Text>
    </Tap>
  )
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
  link: { alignSelf: 'flex-start', paddingVertical: spacing.xs },
})
