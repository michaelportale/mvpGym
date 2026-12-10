// The Live Activity's layout (expo-widgets, @expo/ui; no Swift). The function runs in the widget
// extension's own runtime: it can use only what is declared inside it, its props and the
// environment. Nothing outside the function exists there, theme tokens included, so the few
// sizes it needs arrive in `look` (filled from the tokens by the adapter) and its type comes from
// the system's text styles, which follow Dynamic Type.
import { HStack, Image, Text, VStack } from '@expo/ui/swift-ui'
import { font, frame, monospacedDigit, padding } from '@expo/ui/swift-ui/modifiers'
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets'
import type { RestActivityContent } from './rest-activity.ts'

export type RestActivityProps = RestActivityContent & {
  look: { gap: number; pad: number; timer: number; timerWide: number }
}

const RestActivity = (props: RestActivityProps, environment: LiveActivityEnvironment) => {
  'widget'
  // `isStale` turns true at the rest's end with the app suspended: that is the whole "Rest over".
  const over = props.status === 'over' || (props.status === 'resting' && environment.isStale)
  const title = over ? 'Rest over' : props.status === 'paused' ? 'Rest paused' : 'Rest'
  const range = { lower: new Date(props.fromMs), upper: new Date(props.endsAtMs) }
  const big = [font({ textStyle: 'largeTitle', weight: 'bold' }), monospacedDigit()]
  const small = [font({ textStyle: 'subheadline', weight: 'semibold' }), monospacedDigit()]
  const { gap, pad, timer, timerWide } = props.look
  return {
    banner: (
      <VStack alignment="leading" spacing={gap} modifiers={[padding({ all: pad })]}>
        <HStack spacing={gap}>
          <Image systemName="timer" />
          <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
        </HStack>
        {over ? null : props.status === 'paused' ? (
          <Text modifiers={big}>{props.pausedText}</Text>
        ) : (
          <Text timerInterval={range} countsDown modifiers={big} />
        )}
        <Text modifiers={[font({ textStyle: 'subheadline' })]}>{props.next}</Text>
      </VStack>
    ),
    compactLeading: <Image systemName="timer" />,
    compactTrailing: over ? (
      <Text modifiers={small}>Go</Text>
    ) : props.status === 'paused' ? (
      <Text modifiers={small}>{props.pausedText}</Text>
    ) : (
      // A timer text takes all the width it is given, so it gets a fixed one.
      <Text timerInterval={range} countsDown modifiers={[...small, frame({ width: timer })]} />
    ),
    minimal: <Image systemName="timer" />,
    expandedLeading: <Image systemName="timer" />,
    expandedTrailing: over ? (
      <Text modifiers={small}>Go</Text>
    ) : props.status === 'paused' ? (
      <Text modifiers={small}>{props.pausedText}</Text>
    ) : (
      <Text timerInterval={range} countsDown modifiers={[...small, frame({ width: timerWide })]} />
    ),
    expandedBottom: (
      <VStack alignment="leading" spacing={gap} modifiers={[padding({ horizontal: pad })]}>
        <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
        <Text modifiers={[font({ textStyle: 'subheadline' })]}>{props.next}</Text>
      </VStack>
    ),
  }
}

export default createLiveActivity('RestActivity', RestActivity)
