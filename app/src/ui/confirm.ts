import { Alert } from 'react-native'

export interface ConfirmOptions {
  /** Names the thing, e.g. "Delete Push A?". */
  title: string
  message?: string
  /** The confirming button, e.g. "Delete". */
  confirmLabel: string
  /** The other button, when the message calls it something else, e.g. "Not now". */
  cancelLabel?: string
  destructive?: boolean
}

/** A system alert with Cancel and a named action (F4.10); resolves true only on the action. */
export async function confirm(options: ConfirmOptions): Promise<boolean> {
  return (await choose(options)) === 'confirm'
}

/** `confirm` with a second way to go ahead, listed first; null on Cancel. */
export function choose({
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  otherLabel,
  destructive,
}: ConfirmOptions & { otherLabel?: string }): Promise<'confirm' | 'other' | null> {
  const style = destructive ? 'destructive' : 'default'
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(null) },
        ...(otherLabel === undefined
          ? []
          : [{ text: otherLabel, style, onPress: () => resolve('other') } as const]),
        { text: confirmLabel, style, onPress: () => resolve('confirm') },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    )
  })
}
