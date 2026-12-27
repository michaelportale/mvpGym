import Svg, { Circle, Path } from 'react-native-svg'
import { sizes } from '../theme/tokens.ts'

/** Decorative line icons; the control around them carries the label. */
interface IconProps {
  color: string
  size?: number
}

const stroke = { strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export function GearIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Circle cx={12} cy={12} r={3} stroke={color} {...stroke} />
      <Path
        d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"
        stroke={color}
        {...stroke}
      />
      <Circle cx={12} cy={12} r={7} stroke={color} {...stroke} />
    </Svg>
  )
}

/** A speech bubble with an exclamation mark: the squawk button ("this annoyed me"). */
export function SquawkIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M4 5h16v11H9l-5 4z" stroke={color} {...stroke} />
      <Path d="M12 8v4M12 14.5v0.5" stroke={color} {...stroke} />
    </Svg>
  )
}

export function ChevronLeftIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M15 5l-7 7 7 7" stroke={color} {...stroke} />
    </Svg>
  )
}

export function ChevronRightIcon({ color, size = sizes.iconSmall }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M9 5l7 7-7 7" stroke={color} {...stroke} />
    </Svg>
  )
}

export function ChevronDownIcon({ color, size = sizes.iconSmall }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M5 9l7 7 7-7" stroke={color} {...stroke} />
    </Svg>
  )
}

export function PlusIcon({ color, size = sizes.iconSmall }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M12 5v14M5 12h14" stroke={color} {...stroke} />
    </Svg>
  )
}

export function CheckIcon({ color, size = sizes.iconSmall }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M5 12.5l4.5 4.5L19 7" stroke={color} {...stroke} />
    </Svg>
  )
}

/** The Train tab: a dumbbell. */
export function DumbbellIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M6 7v10M9 5v14M15 5v14M18 7v10M9 12h6M3 10v4M21 10v4" stroke={color} {...stroke} />
    </Svg>
  )
}

/** The Plan tab: a list with a calendar tab. */
export function PlanIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M5 5h14v15H5zM5 9h14M9 3v4M15 3v4M8 13h8M8 16.5h5" stroke={color} {...stroke} />
    </Svg>
  )
}

/** The Exercises tab: a magnifier over a list. */
export function ExercisesIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M4 6h8M4 11h5M4 16h4" stroke={color} {...stroke} />
      <Circle cx={15.5} cy={13.5} r={4.5} stroke={color} {...stroke} />
      <Path d="M19 17l2.5 2.5" stroke={color} {...stroke} />
    </Svg>
  )
}

/** The Today tab: a sun. */
export function TodayIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Circle cx={12} cy={12} r={4} stroke={color} {...stroke} />
      <Path
        d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"
        stroke={color}
        {...stroke}
      />
    </Svg>
  )
}

/** The Progress tab: a rising line over a baseline. */
export function ProgressIcon({ color, size = sizes.icon }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M4 20h16M5 16l4-5 4 3 6-8" stroke={color} {...stroke} />
    </Svg>
  )
}
