import { Alert } from 'react-native'

export interface ConfirmOptions {
  /** Names the thing, e.g. "Delete Push A?". */
  title: string
  message?: string
  /** The confirming button, e.g. "Delete". */
  confirmLabel: string
  destructive?: boolean
}

/** A system alert with Cancel and a named action (F4.10); resolves true only on the action. */
export function confirm({
  title,
  message,
  confirmLabel,
  destructive,
}: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: confirmLabel,
          style: destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })
}
