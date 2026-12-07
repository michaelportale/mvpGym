import { useRef, useState } from 'react'

export type Update<T> = T | ((previous: T) => T)

export interface LatestValue<T> {
  /** The value after every change so far, rendered or not. */
  get(): T
  set(next: Update<T>): void
}

/**
 * A value whose newest state can be read at once. A handler created in an earlier render (a
 * Save tapped right after fast typing) reads get(), never the text of the render it closed over.
 */
export function createLatestValue<T>(initial: T, onChange: (value: T) => void): LatestValue<T> {
  let current = initial
  return {
    get: () => current,
    set(next) {
      current = typeof next === 'function' ? (next as (previous: T) => T)(current) : next
      onChange(current)
    },
  }
}

/**
 * useState for form fields that a save reads: [rendered value, set, latest]. Saves and other
 * handlers read latest(); updaters build on the latest value too. set and latest are stable.
 */
export function useLatest<T>(initial: T | (() => T)): [T, (next: Update<T>) => void, () => T] {
  const [value, setValue] = useState(initial)
  const box = useRef<LatestValue<T> | null>(null)
  // Through an updater, so a function value is stored rather than called.
  if (box.current === null) box.current = createLatestValue(value, (v) => setValue(() => v))
  const latest = box.current
  return [value, latest.set, latest.get]
}
