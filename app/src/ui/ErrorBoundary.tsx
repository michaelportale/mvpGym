import { Component, type ErrorInfo, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { spacing } from '../theme/tokens.ts'
import { Button } from './Button.tsx'
import { Text } from './Text.tsx'

interface Props {
  children: ReactNode
  /** Given below a stack's root: the fallback also offers Back, a way out of a screen that
   * crashes on every render. */
  onBack?: () => void
}

interface State {
  failed: boolean
  attempt: number
}

/** A render crash shows a plain message, Retry (remounts the children) and Back when given (F2). */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, attempt: 0 }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('screen crashed', error, info.componentStack)
  }

  retry = (): void => {
    this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1 }))
  }

  override render(): ReactNode {
    if (!this.state.failed)
      return (
        <View key={this.state.attempt} style={styles.fill}>
          {this.props.children}
        </View>
      )
    return (
      <View style={[styles.fill, styles.failed]}>
        <Text variant="headline" accessibilityRole="header">
          This screen hit a problem
        </Text>
        <Text variant="secondary" tone="secondary">
          Try again, or go back.
        </Text>
        <Button title="Retry" onPress={this.retry} />
        {this.props.onBack !== undefined && (
          <Button variant="secondary" title="Back" onPress={this.props.onBack} />
        )}
      </View>
    )
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  failed: { justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
})
