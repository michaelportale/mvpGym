import type { VoiceContext } from '@gym-next/core'
import { useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer } from '../../app-context.tsx'
import { createExpoSpeech } from '../../native/expo-speech.ts'
import type { Speech } from '../../native/speech.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Text } from '../../ui/index.ts'
import { BROKE, STARTED, type VoiceFill, voiceFill } from './voice-model.ts'

let speech: Speech | null = null

/**
 * Step 9b: say a set instead of typing it. One tap starts listening, on the phone only; it ends
 * on its own, or on a second tap. What was heard fills the editor and is shown here with anything
 * that needs a look. Nothing is saved until Done, and every fix is a tap on the editor's fields.
 */
export function VoiceBar({
  context,
  unit,
  heard,
  onFill,
  onRejected,
}: {
  context: VoiceContext
  unit: 'kg' | 'lb'
  /** The fill now in the editor, waiting for Done; null when there is none. */
  heard: { text: string; notes: string[] } | null
  onFill: (fill: Extract<VoiceFill, { status: 'filled' }>, text: string) => void
  /** Something was said, or nothing was heard, and the editor was left as it was. */
  onRejected: () => void
}) {
  const announcer = useAnnouncer()
  const [listening, setListening] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
      speech?.stop()
    },
    [],
  )

  const finish = (text: string) => {
    const fill = voiceFill(text, context, unit)
    if (fill.status === 'rejected') {
      setMessage(fill.message)
      announcer.failure(fill.message)
      onRejected()
      return
    }
    setMessage(null)
    announcer.success(`Heard ${text}. Check the set, then tap Done.`)
    onFill(fill, text)
  }

  const press = async () => {
    speech ??= createExpoSpeech()
    if (listening) {
      speech.stop()
      return
    }
    setMessage(null)
    setListening(true)
    let text = ''
    const started = await speech.start({
      onHeard: (said) => {
        text = said
      },
      onEnd: (broke) => {
        if (!alive.current) return
        setListening(false)
        // The recogniser failed and heard nothing: not a set that was misunderstood, so it is
        // not scored against voice.
        if (broke && text === '') {
          setMessage(BROKE)
          announcer.failure(BROKE)
          return
        }
        finish(text)
      },
    })
    if (started === 'started' || !alive.current) return
    setListening(false)
    setMessage(STARTED[started])
    announcer.failure(STARTED[started])
  }

  return (
    <View style={styles.bar}>
      <Button
        variant="secondary"
        title={listening ? 'Listening… tap to finish' : heard ? 'Say it again' : 'Say the set'}
        accessibilityHint="Listens on this phone only. Nothing is saved until you tap Done."
        onPress={() => void press()}
      />
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      {heard !== null && (
        <View style={styles.heard} accessible>
          <Text variant="secondary">{`Heard “${heard.text}”`}</Text>
          {heard.notes.map((note) => (
            <Text key={note} variant="secondary" tone="danger">
              {note}
            </Text>
          ))}
          <Text variant="secondary" tone="secondary">
            Check the weight and reps above. Nothing is saved until you tap Done.
          </Text>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { gap: spacing.sm },
  heard: { gap: spacing.xxs },
})
