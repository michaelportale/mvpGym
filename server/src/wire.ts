import { MAX_PULL_PAGE, MAX_PUSH_BATCH, uuidv7Schema } from '@gym-next/core'
import { z } from 'zod'

export const mutationId = uuidv7Schema
export const maxBatch = MAX_PUSH_BATCH
export const defaultPage = 100
export const maxPage = MAX_PULL_PAGE
export const mutationBody = z.strictObject({
  id: mutationId,
  args: z.record(z.string(), z.unknown()),
})
export const mutationEnvelope = mutationBody.extend({ name: z.string().min(1).max(80) })
export const pushBody = z.strictObject({
  mutations: z.array(mutationEnvelope).min(1).max(maxBatch),
})
export const loginBody = z.strictObject({
  login: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
  device: z.string().min(1).max(128),
})
export const verifyRegistrationBody = z.strictObject({
  ceremonyId: z.string().min(1).max(128),
  response: z.record(z.string(), z.unknown()),
})
export const verifyLoginBody = verifyRegistrationBody.extend({ device: loginBody.shape.device })
