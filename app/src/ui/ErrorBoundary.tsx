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
  /** F2: shares the local data, read straight from storage (resolves with a message, if any). */
  onExport?: () => Promise<string | null>
}

interface State {
  failed: boolean
  attempt: number
  exportMessage: string | null
}

/** A render crash shows a plain message, Retry (remounts the children) and Back when given (F2). */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, attempt: 0, exportMessage: null }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('screen crashed', error, info.componentStack)
  }

  retry = (): void => {
    this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1, exportMessage: null }))
  }

  export = (): void => {
    void this.props.onExport?.().then((exportMessage) => this.setState({ exportMessage }))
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
          {`Your training on this phone is safe. Try again${this.props.onBack ? ', go back' : ''}${this.props.onExport ? ', or export it' : ''}.`}
        </Text>
        <Button title="Retry" onPress={this.retry} />
        {this.props.onExport !== undefined && (
          <Button variant="secondary" title="Export training" onPress={this.export} />
        )}
        {this.state.exportMessage !== null && (
          <Text accessibilityLiveRegion="polite">{this.state.exportMessage}</Text>
        )}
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
