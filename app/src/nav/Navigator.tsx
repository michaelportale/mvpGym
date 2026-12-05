import { type ReactElement, useCallback, useMemo, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useHost } from '../app-context.tsx'
import { SettingsScreen } from '../features/settings/SettingsScreen.tsx'
import { TABS, type TabDef } from '../features/tabs.tsx'
import { colors, spacing } from '../theme/tokens.ts'
import { ErrorBoundary, Tap, Text } from '../ui/index.ts'
import { type Nav, NavContext } from './nav-context.ts'
import {
  activeWorkoutId,
  initialTab,
  popStack,
  popToRoot,
  pushStack,
  type TabId,
  visibleTabs,
} from './routes.ts'

interface Entry {
  key: number
  element: ReactElement
}

/** With no built tab, Settings is the root of a single stack and there is no tab bar. */
type StackId = TabId | 'settings'

/**
 * Bottom tab bar plus one stack per tab, in plain React state. Every entry of every visited stack
 * stays mounted (hidden when not on top), so switching tabs or going back keeps screen state.
 */
export function Navigator({ tabs = TABS }: { tabs?: readonly TabDef[] }) {
  const host = useHost()
  const built = useMemo(() => visibleTabs(tabs.map((t) => t.id)), [tabs])
  const defs = useMemo(() => new Map(tabs.map((t) => [t.id, t])), [tabs])
  const nextKey = useRef(1)
  const rootOf = useCallback(
    (id: StackId): Entry => {
      const Root = id === 'settings' ? SettingsScreen : defs.get(id)?.Root
      if (Root === undefined) throw new Error(`no tab ${id}`)
      return { key: 0, element: <Root /> }
    },
    [defs],
  )
  // D22, decided once at launch: Train while a workout is open, else Today.
  const [current, setCurrent] = useState<StackId>(
    () => initialTab(built, activeWorkoutId(host.engine.view().list('workouts'))) ?? 'settings',
  )
  const [stacks, setStacks] = useState<Partial<Record<StackId, Entry[]>>>(() => ({
    [current]: [rootOf(current)],
  }))

  const update = useCallback(
    (id: StackId, change: (stack: Entry[]) => Entry[]) =>
      setStacks((prev) => ({ ...prev, [id]: change(prev[id] ?? [rootOf(id)]) })),
    [rootOf],
  )

  const switchTab = useCallback(
    (tab: TabId) => {
      if (!built.includes(tab)) return
      if (tab === current)
        update(tab, popToRoot) // a second tap on the selected tab goes to its root
      else {
        setStacks((prev) => (prev[tab] ? prev : { ...prev, [tab]: [rootOf(tab)] }))
        setCurrent(tab)
      }
    },
    [built, current, rootOf, update],
  )

  const push = useCallback(
    (element: ReactElement) => {
      const key = nextKey.current++
      update(current, (stack) => pushStack(stack, { key, element }))
    },
    [current, update],
  )
  const pop = useCallback(() => update(current, popStack), [current, update])
  const openSettings = useCallback(() => push(<SettingsScreen />), [push])
  const hasTabBar = built.length > 0

  return (
    <View style={styles.fill}>
      <View style={styles.fill}>
        {(Object.keys(stacks) as StackId[]).map((id) => (
          <View key={id} style={[styles.fill, id !== current && styles.hidden]}>
            <ErrorBoundary>
              {(stacks[id] ?? []).map((entry, index, stack) => (
                <View
                  key={entry.key}
                  style={[StyleSheet.absoluteFill, index !== stack.length - 1 && styles.hidden]}
                >
                  <NavContext
                    value={
                      {
                        push,
                        pop,
                        canGoBack: index > 0,
                        openSettings: index === 0 && hasTabBar ? openSettings : null,
                        switchTab,
                        hasTabBar,
                      } satisfies Nav
                    }
                  >
                    {entry.element}
                  </NavContext>
                </View>
              ))}
            </ErrorBoundary>
          </View>
        ))}
      </View>
      {hasTabBar && (
        <TabBar
          tabs={built.flatMap((id) => defs.get(id) ?? [])}
          current={current}
          onSelect={switchTab}
        />
      )}
    </View>
  )
}

function TabBar({
  tabs,
  current,
  onSelect,
}: {
  tabs: readonly TabDef[]
  current: StackId
  onSelect: (tab: TabId) => void
}) {
  const insets = useSafeAreaInsets()
  return (
    <View accessibilityRole="tablist" style={[styles.bar, { paddingBottom: insets.bottom }]}>
      {tabs.map(({ id, title, Icon }) => {
        const selected = id === current
        return (
          <Tap
            key={id}
            accessibilityRole="tab"
            accessibilityLabel={title}
            accessibilityState={{ selected }}
            onPress={() => onSelect(id)}
            style={styles.tab}
          >
            <Icon color={selected ? colors.accent : colors.textSecondary} size={24} />
            <Text
              variant="caption"
              tone={selected ? 'accent' : 'secondary'}
              style={selected && styles.selectedLabel}
              numberOfLines={1}
            >
              {title}
            </Text>
          </Tap>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator,
    paddingTop: spacing.xs,
  },
  tab: { flex: 1, minHeight: 49, alignItems: 'center', justifyContent: 'center', gap: 2 },
  selectedLabel: { fontWeight: '600' },
})
