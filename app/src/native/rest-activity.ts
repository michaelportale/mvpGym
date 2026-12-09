// The Live Activity port (step 9d): the rest countdown and the next set on the Lock Screen and
// in the Dynamic Island. Display only: it has no buttons and never alerts, so the rest
// notification stays the one rest-end alert. Kept apart from its native adapter so Vitest never
// loads the native modules.

export interface RestActivityContent {
  /**
   * `resting` counts down to `endsAtMs`; the system marks it stale at that moment and the
   * layout then reads "Rest over" without the app running. `paused` shows `pausedText`.
   */
  status: 'resting' | 'paused' | 'over'
  /** Epoch ms: when this content was made (the countdown's start), and when the rest ends. */
  fromMs: number
  endsAtMs: number
  /** The time left while paused, as "1:30"; empty otherwise. */
  pausedText: string
  /** "Next: Bench Press, set 2", or "Back to your workout". */
  next: string
}

export interface RestActivityPort {
  /** Shows the content, starting the activity if there is none. A tap on it opens `url`. */
  show(content: RestActivityContent, url: string): Promise<void>
  /** Removes the activity, including one left by an earlier launch. */
  end(): Promise<void>
}
