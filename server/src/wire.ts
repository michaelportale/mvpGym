import {
  displayNameSchema,
  MAX_PULL_PAGE,
  MAX_PUSH_BATCH,
  mutationReason,
  uuidv7Schema,
  withReadScope,
} from '@mvpgym/core'
import { z } from 'zod'
import { TOKEN_SCOPES } from './auth.ts'

export const mutationId = uuidv7Schema
export const maxBatch = MAX_PUSH_BATCH
export const defaultPage = 100
export const maxPage = MAX_PULL_PAGE
export const mutationBody = z.strictObject({
  id: mutationId,
  args: z.record(z.string(), z.unknown()),
  // A sibling of args, not inside it: see mutationReason in core/src/mutation.ts.
  reason: mutationReason.optional(),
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
/** Login's fields plus the one-time setup code as typed (dash, spaces and case are forgiven). */
/**
 * A first password has a minimum, unlike the password of a login (which only has to match one
 * already stored). The lengths here are in characters; the server also refuses more than 1,024
 * UTF-8 bytes, which a schema length cannot say.
 */
export const setupBody = loginBody.extend({
  code: z.string().min(1).max(32),
  password: z
    .string()
    .min(15)
    .max(1024)
    .describe('The new password: at least 15 characters and at most 1,024 UTF-8 bytes.'),
})
/** A new account made in the app: login's fields, a name, a unit and setup's password rule. */
export const signupBody = loginBody.extend({
  displayName: displayNameSchema,
  unit: z.enum(['kg', 'lb']),
  password: setupBody.shape.password,
})
export const verifyRegistrationBody = z.strictObject({
  ceremonyId: z.string().min(1).max(128),
  response: z.record(z.string(), z.unknown()),
})
export const verifyLoginBody = verifyRegistrationBody.extend({ device: loginBody.shape.device })
export const maxTokenDays = 365
export const defaultTokenDays = 90
export const createTokenBody = z
  .strictObject({
    name: z.string().min(1).max(64),
    scopes: z.array(z.enum(TOKEN_SCOPES)).min(1).max(TOKEN_SCOPES.length),
    // Every token expires: null or a missing bound is invalid, an omitted value means the default.
    expiresInDays: z.int().min(1).max(maxTokenDays).default(defaultTokenDays),
  })
  // A body or nutrition write scope only comes with its read scope (core READ_SCOPE_OF_WRITE).
  .refine(
    ({ scopes }) =>
      scopes.every((scope) => withReadScope(scope).every((s) => (scopes as string[]).includes(s))),
    { path: ['scopes'], message: 'A body or nutrition write scope needs its read scope' },
  )
  .describe(
    'A token with `body:write` must also hold `body:read`, and one with `nutrition:write` must ' +
      'also hold `nutrition:read`.',
  )
export const auditPageLimit = 200
export const acceptFriendBody = z.strictObject({ code: z.string().min(1).max(32) })
/** An OAuth authorization code: URL-safe characters only, so the callback page can reflect it. */
export const WHOOP_CODE = /^[A-Za-z0-9._~-]{1,2048}$/
/** A connect state as `POST /v1/whoop/connect` issues it (32 random bytes, base64url). */
export const WHOOP_STATE = /^[A-Za-z0-9_-]{43}$/
export const whoopCompleteBody = z.strictObject({
  code: z.string().regex(WHOOP_CODE),
  state: z.string().regex(WHOOP_STATE),
})
