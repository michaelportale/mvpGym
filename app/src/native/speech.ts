// The speech port: tap to talk, on the device only. Kept apart from its native adapter so Vitest
// never loads the native module. The flow here is what guarantees nothing listens where the
// phone cannot recognise on the device: the adapter only supplies the module's calls.

export type SpeechStart =
  | 'started'
  /** The phone has no on-device model for speech, or the build has no speech module. */
  | 'unsupported'
  /** Microphone access was refused. */
  | 'denied'
  | 'failed'

export interface SpeechHandlers {
  /** The final transcript of one utterance. */
  onHeard(text: string): void
  /**
   * Always the last call of a session. `broke` is true when the recogniser itself failed (not
   * available, interrupted, no audio): that is not something the speaker said, so it must not
   * be scored as a set that was not understood.
   */
  onEnd(broke: boolean): void
}

export interface Speech {
  /** Starts one utterance; it ends by itself on a final result or silence. */
  start(handlers: SpeechHandlers): Promise<SpeechStart>
  /** Ends the utterance early and returns what was heard so far. */
  stop(): void
}

/** The native module's calls, as the flow needs them. Each `on…` returns its own remover. */
export interface NativeSpeech {
  supported(): boolean
  askMicrophone(): Promise<boolean>
  onResult(listener: (text: string | null, final: boolean) => void): () => void
  onError(listener: (code: string) => void): () => void
  onEnd(listener: () => void): () => void
  /** Must start on-device recognition only. */
  start(): void
  stop(): void
}

/** Errors that mean nobody spoke. Every other error is the recogniser's own. */
const QUIET = new Set(['no-speech', 'speech-timeout', 'aborted'])

export function createSpeech(load: () => Promise<NativeSpeech | null>): Speech {
  let native: NativeSpeech | null = null
  return {
    async start(handlers) {
      let off: (() => void)[] = []
      const release = () => {
        for (const remove of off) remove()
        off = []
      }
      try {
        native ??= await load()
        if (native === null || !native.supported()) return 'unsupported'
        if (!(await native.askMicrophone())) return 'denied'
        let broke = false
        off = [
          native.onResult((text, final) => {
            if (final && text !== null) handlers.onHeard(text)
          }),
          native.onError((code) => {
            if (!QUIET.has(code)) broke = true
          }),
          native.onEnd(() => {
            release()
            handlers.onEnd(broke)
          }),
        ]
        native.start()
        return 'started'
      } catch {
        release()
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
