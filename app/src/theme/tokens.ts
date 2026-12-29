// The only place colours are written down. Everything else reads these tokens (a static test
// enforces it). Dark-first graphite surfaces; one icy-blue accent family kept for meaning:
// the primary action, progress and done marks. No orange, no bevels.
import type { TextStyle } from 'react-native'

export const colors = {
  background: '#0D0F12',
  surface: '#15181C',
  surfaceRaised: '#1D2126',
  separator: '#2B3036',
  text: '#EDF0F3',
  textSecondary: '#A4ACB6',
  /** Active set, primary action, selected tab. */
  accent: '#8ECDF5',
  /** Done marks (always paired with a tick or text, never colour alone). */
  accentDone: '#B5E0FA',
  /** Rest timer and progress. */
  accentRest: '#6FB4E3',
  /** Text and glyphs on an accent or danger fill. */
  onAccent: '#0A1520',
  danger: '#FF6B78',
  scrim: 'rgba(0, 0, 0, 0.6)',
} as const

export type ColorToken = keyof typeof colors

export const spacing = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const
export const radii = { sm: 8, md: 12, lg: 16, pill: 999 } as const

/** Smallest tap target in points (F4.6); ui/Tap pads every control's hit area to it. */
export const MIN_TARGET = 44

/** Fixed component sizes in points. */
export const sizes = {
  /** Keypad and stepper keys (F4.6). */
  key: 56,
  button: 50,
  field: 48,
  tabBar: 49,
  icon: 24,
  iconSmall: 20,
  border: 1,
  /** The day in a week row ("Wed 30"), so the workouts beside it line up. */
  dayColumn: 56,
  syncBadgeMaxWidth: 220,
  /** Step 9d: the fixed width of the Live Activity's countdown, compact and expanded. */
  activityTimer: 44,
  activityTimerWide: 52,
  /** Line charts (Exercises history, Progress). */
  chartHeight: 160,
  /** Exercise stills are 3:2 photos. */
  stillAspectRatio: 1.5,
  /** The front-and-back muscle map's height; its width follows the viewBox. */
  muscleMapHeight: 220,
  /** Progress bars (weekly volume against the plan, muscle balance). */
  bar: 6,
  /** Progress photo thumbnails (gallery, workout detail). */
  photoThumb: 96,
  /** The before/after compare view. */
  photoCompare: 420,
  /** The compare view's drag handle line. */
  compareHandle: 3,
  /** The share card's drawing width (its viewBox; it scales to the screen width). */
  shareCard: 340,
} as const

export const opacity = {
  pressed: 0.6,
  disabled: 0.4,
  /** A muscle worked secondarily on the muscle map (primary is full accent). */
  secondaryMuscle: 0.45,
  /** The faintest worked muscle on the muscle-load map (the most worked is full accent). */
  loadMuscleMin: 0.2,
  /** Single weigh-ins under the body-weight trend line (the line is full accent). */
  chartDot: 0.45,
} as const

/** Roughly iOS's largest accessibility text size (AX5) as React Native reports it. */
export const MAX_FONT_SCALE = 3.12

/** From this system text scale on, a row's columns stack instead of squeezing each other. */
export const STACK_FONT_SCALE = 1.5

export interface TextStyleToken {
  fontSize: number
  fontWeight: TextStyle['fontWeight']
  fontVariant?: TextStyle['fontVariant']
  /** Cap on the system font multiplier (`maxFontSizeMultiplier`). */
  maxScale: number
}

const TABULAR: TextStyle['fontVariant'] = ['tabular-nums']

/**
 * System fonts. The primary action is never capped, so secondary text can never outgrow it.
 * Big numbers are capped so they scroll instead of wrapping digits.
 */
export const textStyles = {
  /** The "what now?" figure. */
  display: { fontSize: 56, fontWeight: '700', fontVariant: TABULAR, maxScale: 1.6 },
  title: { fontSize: 28, fontWeight: '700', maxScale: 2 },
  headline: { fontSize: 17, fontWeight: '600', maxScale: MAX_FONT_SCALE },
  body: { fontSize: 17, fontWeight: '400', maxScale: MAX_FONT_SCALE },
  number: { fontSize: 17, fontWeight: '600', fontVariant: TABULAR, maxScale: MAX_FONT_SCALE },
  button: { fontSize: 17, fontWeight: '600', maxScale: MAX_FONT_SCALE },
  secondary: { fontSize: 15, fontWeight: '400', maxScale: 2.5 },
  caption: { fontSize: 13, fontWeight: '400', maxScale: 2 },
} as const satisfies Record<string, TextStyleToken>

export type TextVariant = keyof typeof textStyles

/** A line's height against its font size, rounded up from what iOS gives the system font. */
export const LINE_HEIGHT = 1.2

/** The rendered size of a style at a system font multiplier, after its cap. */
export function scaledFontSize(style: TextStyleToken, fontScale: number): number {
  return style.fontSize * Math.min(fontScale, style.maxScale)
}

/** Interaction timings in ms. */
export const timing = {
  /** A second press on the one-tap Done button inside this window is a bounce, not a new set. */
  repeatTapGuard: 800,
  /** Touches ignored after the Focus keypad closes: a bounce would hit what took its place. */
  keypadClosed: 500,
  /** S16: holding a stepper starts repeating after this long... */
  holdRepeatDelay: 400,
  /** ...then steps about 8 times a second. */
  holdRepeatInterval: 125,
  /** Exercise stills alternate start and end positions about once a second (§5.3). */
  stillFrame: 1000,
} as const

const MOTION = { quick: 120, standard: 220, slow: 320 } as const

/** Animation durations in ms; every one is 0 (an instant change) under Reduce Motion. */
export function durations(reduceMotion: boolean): Record<keyof typeof MOTION, number> {
  return reduceMotion ? { quick: 0, standard: 0, slow: 0 } : { ...MOTION }
}

export type MotionName = keyof typeof MOTION

/** One named duration; 0 under Reduce Motion. An unknown name throws, so a typo never animates. */
export function motionDuration(name: string, reduceMotion: boolean): number {
  if (!Object.hasOwn(MOTION, name)) throw new RangeError(`unknown motion ${name}`)
  return durations(reduceMotion)[name as MotionName]
}

function luminance(hex: string): number {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new RangeError(`expected #rrggbb, got ${hex}`)
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2 contrast ratio between two `#rrggbb` colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
