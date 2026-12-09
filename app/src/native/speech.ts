// The speech port: push-to-talk, on the device only. Kept apart from its native adapter so
// Vitest never loads the native module, and so nothing can start a recogniser that sends audio
// to a server: the adapter refuses when the phone cannot recognise on the device.

export type SpeechStart =
  | 'started'
  /** The phone has no on-device model for speech: voice stays off. */
  | 'unsupported'
  /** Microphone access was refused. */
  | 'denied'
  | 'failed'

export interface SpeechHandlers {
  /** The final transcript of one utterance. */
  onHeard(text: string): void
  /** Always the last call of a session, with or without a transcript. */
  onEnd(): void
}

export interface Speech {
  /** Starts one utterance; it ends by itself on a final result or silence. */
  start(handlers: SpeechHandlers): Promise<SpeechStart>
  /** Ends the utterance early and returns what was heard so far. */
  stop(): void
}
