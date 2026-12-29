// Settings > Agent access (F8): the owner's agent tokens over the HTTP API with the session token.
// A new token's secret exists only in the creation result: it is shown once and never stored,
// logged or listed on the phone.
import { READ_SCOPE_OF_WRITE, withReadScope } from '@mvpgym/core'
import type { Api } from '../../api/api-client.ts'
import { failureWords, type Outcome, outcomeOf } from '../../api/api-words.ts'

export interface TokenSummary {
  id: string
  name: string
  scopes: string[]
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

/** The server's token scopes in words. `off`: unticked by default (D26: deleting needs its own). */
export const SCOPE_CHOICES = [
  { scope: 'training:read', title: 'Read training', off: false },
  { scope: 'routines:write', title: 'Change routines and the schedule', off: false },
  { scope: 'exercises:write', title: 'Change your exercises', off: false },
  { scope: 'workouts:write', title: 'Log workouts and sets', off: false },
  { scope: 'workouts:delete', title: 'Delete workouts, sets and cardio', off: true },
  { scope: 'settings:write', title: 'Change settings', off: false },
  { scope: 'body:read', title: 'Read body weight, measurements, goals and plans', off: false },
  { scope: 'body:write', title: 'Change body weight, measurements, goals and plans', off: false },
  { scope: 'body:delete', title: 'Delete weigh-ins, measurements, goals and plans', off: true },
  { scope: 'nutrition:read', title: 'Read nutrition', off: false },
  { scope: 'nutrition:write', title: 'Change nutrition', off: false },
  { scope: 'proposals:write', title: 'Propose changes for you to approve', off: false },
] as const

/** F10: a coach reads training and proposes changes; nothing changes until the owner approves. */
export const COACH_PRESET: readonly string[] = ['training:read', 'proposals:write']
export const EXPIRY_CHOICES = [30, 90] as const
export const DEFAULT_EXPIRY_DAYS = 90
export const MAX_EXPIRY_DAYS = 365

export interface TokenForm {
  name: string
  scopes: readonly string[]
  expiresInDays: number
}

/**
 * The permissions after a tap on one. A permission to change body or nutrition data only comes
 * with the one to read it (the server refuses the write alone): ticking the write ticks the
 * read, and unticking the read unticks the write.
 */
export function toggleScope(scopes: readonly string[], scope: string): string[] {
  if (scopes.includes(scope)) {
    const needsIt = (other: string) => READ_SCOPE_OF_WRITE[other] === scope
    return scopes.filter((other) => other !== scope && !needsIt(other))
  }
  return [...scopes, ...withReadScope(scope).filter((added) => !scopes.includes(added))]
}

export function tokenFormError(form: TokenForm): string | null {
  if (form.name.trim() === '') return 'Give the token a name.'
  if (form.scopes.length === 0) return 'Pick at least one permission.'
  if (form.scopes.some((scope) => withReadScope(scope).some((s) => !form.scopes.includes(s))))
    return 'A permission to change body or nutrition data needs the one to read it.'
  if (
    !Number.isInteger(form.expiresInDays) ||
    form.expiresInDays < 1 ||
    form.expiresInDays > MAX_EXPIRY_DAYS
  )
    return `Choose an expiry from 1 to ${MAX_EXPIRY_DAYS} days.`
  return null
}

function summaryOf(value: unknown): TokenSummary | null {
  const t = value as Record<string, unknown> | null
  if (
    t === null ||
    typeof t !== 'object' ||
    typeof t.id !== 'string' ||
    typeof t.name !== 'string' ||
    !Array.isArray(t.scopes) ||
    typeof t.createdAt !== 'string' ||
    typeof t.expiresAt !== 'string'
  )
    return null
  // Copy only the summary fields, so a secret in the same object is never carried along.
  return {
    id: t.id,
    name: t.name,
    scopes: t.scopes.filter((s): s is string => typeof s === 'string'),
    createdAt: t.createdAt,
    expiresAt: t.expiresAt,
    lastUsedAt: typeof t.lastUsedAt === 'string' ? t.lastUsedAt : null,
    revokedAt: typeof t.revokedAt === 'string' ? t.revokedAt : null,
  }
}

export async function listTokens(
  api: Api,
): Promise<{ kind: 'ok'; tokens: TokenSummary[] } | { kind: 'failed'; message: string }> {
  const result = await api.get('/v1/tokens')
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const tokens = (result.body as { tokens?: unknown } | null)?.tokens
  return {
    kind: 'ok',
    tokens: Array.isArray(tokens) ? tokens.flatMap((t) => summaryOf(t) ?? []) : [],
  }
}

export async function createToken(
  api: Api,
  form: TokenForm,
): Promise<
  { kind: 'created'; token: TokenSummary; secret: string } | { kind: 'failed'; message: string }
> {
  const invalid = tokenFormError(form)
  if (invalid !== null) return { kind: 'failed', message: invalid }
  const result = await api.post('/v1/tokens', {
    name: form.name.trim(),
    scopes: [...form.scopes],
    expiresInDays: form.expiresInDays,
  })
  if (result.kind === 'refused' && result.code === 'too_many_attempts')
    return {
      kind: 'failed',
      message: 'You have made 100 tokens in the last 24 hours. Try again tomorrow.',
    }
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const token = summaryOf(result.body)
  const secret = (result.body as { token?: unknown } | null)?.token
  if (token === null || typeof secret !== 'string')
    return { kind: 'failed', message: 'The server sent an unreadable answer.' }
  return { kind: 'created', token, secret }
}

export async function revokeToken(api: Api, id: string): Promise<Outcome> {
  return outcomeOf(await api.del(`/v1/tokens/${encodeURIComponent(id)}`))
}

export function tokenState(t: TokenSummary, nowMs: number): 'active' | 'expired' | 'revoked' {
  if (t.revokedAt !== null) return 'revoked'
  return Date.parse(t.expiresAt) <= nowMs ? 'expired' : 'active'
}

export function scopeWords(scopes: readonly string[]): string {
  const titles = SCOPE_CHOICES.filter((c) => scopes.includes(c.scope)).map((c) => c.title)
  return titles.length === 0 ? 'No permissions' : titles.join(', ')
}
