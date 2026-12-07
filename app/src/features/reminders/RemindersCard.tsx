import { isReminderTime } from '@gym-next/core'
import { useState } from 'react'
import { useAnnouncer } from '../../app-context.tsx'
import { appNotifications, appReminderStore } from '../../platform.ts'
import { Card, ListRow, Text, TextField, useLatest } from '../../ui/index.ts'
import { turnRemindersOn } from './reminders-model.ts'

/** Settings > Notifications (F11, D24, D34): local reminders on planned days and the nudge. */
export function RemindersCard() {
  const store = appReminderStore()
  const announcer = useAnnouncer()
  const [settings, setSettings] = useState(store.get)
  const [time, setTime, latestTime] = useLatest(settings.time)
  const [message, setMessage] = useState<string | null>(null)

  function save(next: typeof settings) {
    try {
      store.set(next)
      setSettings(next)
    } catch {
      setMessage('Not saved. This phone could not store it.')
    }
  }

  async function toggle() {
    if (settings.on) {
      save({ ...settings, on: false })
      setMessage(null)
      announcer.say('Reminders off')
      return
    }
    // Asked here, in context, never at launch.
    const answer = await turnRemindersOn(appNotifications()).catch(() => 'denied' as const)
    if (answer !== 'granted') {
      setMessage('Notifications are off for mvpGym. Turn them on in the iPhone Settings app first.')
      announcer.failure('Reminders not turned on')
      return
    }
    save({ ...settings, on: true })
    setMessage(null)
    announcer.success('Reminders on')
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Reminders
      </Text>
      <ListRow
        title="Remind me on planned days"
        selected={settings.on}
        onPress={() => void toggle()}
        accessibilityHint="Local notifications from this phone; nothing is sent by the server"
      />
      {settings.on && (
        <>
          <TextField
            label="Reminder time (24-hour, like 18:00)"
            value={time}
            onChangeText={setTime}
            onEndEditing={() => {
              const typed = latestTime().trim()
              if (isReminderTime(typed)) {
                save({ ...settings, time: typed })
                setMessage(null)
              } else setMessage('Enter a time like 07:30 or 18:00.')
            }}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
          />
          <ListRow
            title="Nudge me in the evening if nothing is logged"
            selected={settings.nudge}
            onPress={() => save({ ...settings, nudge: !settings.nudge })}
            accessibilityHint="Between 20:00 and 21:30 on a planned day; stops after three missed days in a row"
          />
        </>
      )}
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Text variant="caption" tone="secondary">
        Reminders follow your Plan schedule for the next two weeks and are set on this phone only.
      </Text>
    </Card>
  )
}
