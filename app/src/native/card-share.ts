// The friend card goes to the share sheet as a picture of the card, or as text when the picture
// cannot be taken. The platform calls are injected (share.ts adapts react-native-view-shot and
// React Native's Share) so the fallback is testable; nothing here loads a native module.

export interface CardSharePorts {
  /** Renders the card on screen to a temporary PNG; resolves its file URI. */
  capture(): Promise<string>
  shareImage(uri: string): Promise<void>
  shareText(text: string): Promise<void>
  /** Deletes the temporary PNG. A failure is not an error. */
  release(uri: string): void
}

/** Shares the card as an image; falls back to `text` when the capture or the image share fails. */
export async function shareCard(ports: CardSharePorts, text: string): Promise<'image' | 'text'> {
  let uri: string
  try {
    uri = await ports.capture()
  } catch {
    await ports.shareText(text)
    return 'text'
  }
  try {
    await ports.shareImage(uri)
  } catch {
    await ports.shareText(text)
    return 'text'
  } finally {
    try {
      ports.release(uri)
    } catch {
      // iOS clears the temporary folder eventually; the share result matters more.
    }
  }
  return 'image'
}
