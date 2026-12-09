// Native adapter for speech.ts (expo-speech-recognition). On-device only: recognition is never
// started without `requiresOnDeviceRecognition`, so no audio leaves the phone. On iOS that mode
// needs the microphone permission only. The module is loaded on first use, so a build made
// before it was added still opens and simply reports voice as unsupported.
import type { Speech } from './speech.ts'

/** Words the grammar expects, to bias the recogniser toward them. */
const HINTS = [
  'for',
  'reps',
  'in reserve',
  'same again',
  'plus',
  'minus',
  'each',
  'per side',
  'pounds',
  'kilos',
  'bodyweight',
]

type Native = typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule

async function load(): Promise<Native | null> {
  try {
    return (await import('expo-speech-recognition')).ExpoSpeechRecognitionModule
  } catch {
    return null
  }
}

export function createExpoSpeech(): Speech {
  let native: Native | null = null
  return {
    async start(handlers) {
      try {
        native ??= await load()
        if (native === null || !native.supportsOnDeviceRecognition()) return 'unsupported'
        const permission = await native.requestMicrophonePermissionsAsync()
        if (!permission.granted) return 'denied'
        const result = native.addListener('result', (event) => {
          const text = event.results[0]?.transcript
          if (event.isFinal && typeof text === 'string') handlers.onHeard(text)
        })
        const end = native.addListener('end', () => {
          result.remove()
          end.remove()
          handlers.onEnd()
        })
        native.start({
          lang: 'en-US',
          interimResults: false,
          maxAlternatives: 1,
          continuous: false,
          requiresOnDeviceRecognition: true,
          addsPunctuation: false,
          contextualStrings: HINTS,
        })
        return 'started'
      } catch {
        return 'failed'
      }
    },
    stop() {
      try {
        native?.stop()
      } catch {
        // Nothing was running.
      }
    },
  }
}
