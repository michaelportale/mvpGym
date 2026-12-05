// Native wiring only: nothing here runs under Vitest.
import { NotificationFeedbackType, notificationAsync } from 'expo-haptics'
import { createHaptics, type HapticPattern, type Haptics } from './haptics.ts'

const FEEDBACK: Record<HapticPattern, NotificationFeedbackType> = {
  success: NotificationFeedbackType.Success,
  warning: NotificationFeedbackType.Warning,
  error: NotificationFeedbackType.Error,
}

export function createExpoHaptics(): Haptics {
  return createHaptics((pattern) => notificationAsync(FEEDBACK[pattern]))
}
