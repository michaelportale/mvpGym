import { uuidv7 } from '@gym-next/core'
import { randomBytes } from '../../random.ts'

/** A new row id (uuidv7) for anything Train writes, rollbacks included. */
export const newRowId = (): string => uuidv7(Date.now(), randomBytes(10))
