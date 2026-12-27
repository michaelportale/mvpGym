import type { PlanMode } from '@mvpgym/core'
import { type ReactNode, useRef, useState } from 'react'
import { View } from 'react-native'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { colors } from '../../theme/tokens.ts'
import { Card, ChevronDownIcon, confirm, Empty, ListRow, Sheet, Text } from '../../ui/index.ts'
import { CardHeader, HeaderButton } from './CardHeader.tsx'
import { createSubmitGuard, modeQuestion } from './plan-sheet-model.ts'
import { MODE_NAMES, planOf, setMode } from './schedule-model.ts'
import { scheduleCtx, useWriteFeedback } from './use-plan.ts'

const CHOICES = [
  { mode: 'week', detail: 'Same days every week' },
  { mode: 'rotation', detail: 'In order, whenever you train' },
  { mode: 'none', detail: 'Train whatever you like' },
] as const

const HEADINGS = { week: 'Your week', rotation: 'Your rotation' } as const

/**
 * The schedule card: how you train as a question until it is answered, then a heading that can
 * change it over that mode's own content. Its sheet stays mounted while the content switches.
 */
export function ModeCard({ children }: { children: (mode: 'week' | 'rotation') => ReactNode }) {
  const host = useHost()
  const view = useView()
  const haptics = useHaptics()
  const feedback = useWriteFeedback()
  const [choosing, setChoosing] = useState(false)
  // A double tap would otherwise ask twice. Each opening of the sheet takes a new guard; the card's
  // own rows can come back, so theirs is never spent.
  const sheetSubmit = useRef(createSubmitGuard())
  const cardSubmit = useRef(createSubmitGuard())
  const mode = planOf(view)?.mode ?? null

  if (mode === null)
    return (
      <Card>
        <Empty title="Loading your plan" message="It arrives with the first sync." />
      </Card>
    )

  function close() {
    feedback.clear()
    setChoosing(false)
  }

  function open() {
    sheetSubmit.current = createSubmitGuard()
    setChoosing(true)
  }

  async function choose(next: PlanMode): Promise<boolean> {
    const question = modeQuestion(host.engine.view(), next, scheduleCtx())
    if (question !== null && !(await confirm(question))) return false
    const outcome = setMode(host.engine, next, { confirmed: true }, scheduleCtx())
    if (outcome.status === 'confirm') return false // never, once confirmed
    if (!feedback.report(outcome, MODE_NAMES[next])) return false
    if (next !== mode) haptics.play('saved')
    close()
    return true
  }

  const rows = (choices: readonly (typeof CHOICES)[number][], inSheet: boolean) =>
    choices.map((choice) => (
      <ListRow
        key={choice.mode}
        title={MODE_NAMES[choice.mode]}
        detail={choice.detail}
        selected={inSheet ? choice.mode === mode : undefined}
        onPress={() =>
          inSheet
            ? sheetSubmit.current(() => choose(choice.mode))
            : cardSubmit.current(async () => (await choose(choice.mode)) && false)
        }
      />
    ))

  return (
    <Card>
      {mode === 'none' ? (
        <>
          <CardHeader title="How do you want to train?" />
          {feedback.error !== null && !choosing && (
            <Text tone="danger" accessibilityLiveRegion="polite">
              {feedback.error}
            </Text>
          )}
          <View>{rows(CHOICES.slice(0, 2), false)}</View>
        </>
      ) : (
        <>
          <CardHeader title={HEADINGS[mode]}>
            <HeaderButton
              title={MODE_NAMES[mode]}
              accessibilityLabel={`How you train, ${MODE_NAMES[mode]}`}
              accessibilityHint="Switches between a fixed week, a rotation and no schedule"
              icon={<ChevronDownIcon color={colors.accent} />}
              onPress={open}
            />
          </CardHeader>
          {children(mode)}
        </>
      )}
      <Sheet
        visible={choosing}
        title="How you train"
        closeLabel="Close"
        error={feedback.error}
        onClose={close}
      >
        {rows(CHOICES, true)}
      </Sheet>
    </Card>
  )
}
