// Native adapter for speech.ts (expo-speech-recognition). On-device only: recognition is never
// started without `requiresOnDeviceRecognition`, so no audio leaves the phone. On iOS that mode
// needs the microphone permission only. The module is loaded on first use, so a build made
// before it was added still opens and simply reports voice as unsupported.
import { createSpeech, type NativeSpeech, type Speech } from './speech.ts'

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

async function load(): Promise<NativeSpeech | null> {
  try {
    const native = (await import('expo-speech-recognition')).ExpoSpeechRecognitionModule
    return {
      supported: () => native.supportsOnDeviceRecognition(),
      askMicrophone: async () => (await native.requestMicrophonePermissionsAsync()).granted,
      onResult: (listener) => {
        const sub = native.addListener('result', (event) =>
          listener(event.results[0]?.transcript ?? null, event.isFinal),
        )
        return () => sub.remove()
      },
      onError: (listener) => {
        const sub = native.addListener('error', (event) => listener(event.error))
        return () => sub.remove()
      },
      onEnd: (listener) => {
        const sub = native.addListener('end', listener)
        return () => sub.remove()
      },
      start: () =>
        native.start({
          lang: 'en-US',
          interimResults: false,
          maxAlternatives: 1,
          continuous: false,
          requiresOnDeviceRecognition: true,
          addsPunctuation: false,
          contextualStrings: HINTS,
        }),
      stop: () => native.stop(),
    }
  } catch {
    return null
  }
}

export function createExpoSpeech(): Speech {
  return createSpeech(load)
}
