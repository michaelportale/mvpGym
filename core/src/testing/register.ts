import { REGISTER, type Register, type RuleId } from '../science.ts'

/** A copy of the register with one value replaced, for drift tests. */
export function stubRegister(id: RuleId, key: string, value: number): Register {
  const entry = REGISTER[id]
  return { ...REGISTER, [id]: { ...entry, values: { ...entry.values, [key]: value } } }
}
