// Settings > Security (F12): the owner's own security events from GET /v1/audit, plus each agent
// token's last use from GET /v1/tokens (the server keeps last use per token, not as audit events).
// The server scopes both to the signed-in account; neither holds secrets, IPs or user agents.
import type { Api } from '../../api/api-client.ts'
import { failureWords } from '../../api/api-words.ts'
import type { TokenSummary } from '../agents/tokens-model.ts'

export interface SecurityEvent {
  seq: number
  at: string
  kind: string
  /** "Signed in", "Failed sign-in", "Agent token created"... */
  title: string
  /** Extra words from the event detail, or null. */
  detail: string | null
  /** A failed sign-in: worth checking it was you. */
  warning: boolean
}

/** How many events the screen asks for (the server's default page). */
export const AUDIT_PAGE = 50

const TITLES: Readonly<Record<string, string>> = {
  'login.ok': 'Signed in',
  'login.failed': 'Failed sign-in',
  logout: 'Signed out',
  'session.renewed': 'Session renewed',
  'session.revoked': 'Signed out a device',
  'token.created': 'Agent token created',
  'token.revoked': 'Agent token revoked',
  'mutation.reverted': 'Agent change undone',
  'account.disabled': 'Account disabled',
  'account.enabled': 'Account enabled',
  'account.invited': 'Account invited',
  'account.setup': 'Password set',
  'account.signup': 'Account created',
  'friend.added': 'Friend added',
  'friend.removed': 'Friend removed',
}

function detailWords(kind: string, detail: Record<string, unknown>): string | null {
  if (kind === 'login.failed') {
    if (detail.reason === 'disabled') return 'The account was disabled'
    if (detail.reason === 'setup') return 'A setup code was not accepted'
    return 'The password did not match'
  }
  if (kind === 'token.created' && Array.isArray(detail.scopes)) {
    const scopes = detail.scopes.filter((s): s is string => typeof s === 'string')
    return scopes.length === 0 ? null : `Access: ${scopes.join(', ')}`
  }
  if (kind === 'token.revoked' && detail.by === 'operator') return 'By the server operator'
  if (kind === 'account.disabled' || kind === 'account.invited') return 'By the server operator'
  if (kind === 'account.setup') return 'With a setup code'
  if (kind === 'account.signup') return 'In the app'
  return null
}

function eventFrom(value: unknown): SecurityEvent[] {
  const e = value as Record<string, unknown> | null
  if (
    typeof e?.seq !== 'number' ||
    typeof e.at !== 'string' ||
    !Number.isFinite(Date.parse(e.at)) ||
    typeof e.kind !== 'string'
  )
    return []
  const detail =
    typeof e.detail === 'object' && e.detail !== null ? (e.detail as Record<string, unknown>) : {}
  return [
    {
      seq: e.seq,
      at: e.at,
      kind: e.kind,
      title: TITLES[e.kind] ?? e.kind,
      detail: detailWords(e.kind, detail),
      warning: e.kind === 'login.failed',
    },
  ]
}

/** The newest events first; malformed rows are dropped. */
export async function listSecurityEvents(
  api: Api,
): Promise<{ kind: 'ok'; events: SecurityEvent[] } | { kind: 'failed'; message: string }> {
  const result = await api.get(`/v1/audit?limit=${AUDIT_PAGE}`)
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const list = (result.body as { events?: unknown } | null)?.events
  const events = (Array.isArray(list) ? list : []).flatMap(eventFrom)
  events.sort((a, b) => b.seq - a.seq)
  return { kind: 'ok', events }
}

export interface TokenUse {
  id: string
  name: string
  /** null: never used. */
  lastUsedAt: string | null
  /** Why the token no longer works, or null while it is live. */
  status: 'Revoked' | 'Expired' | null
}

/** Every agent token with its last use, most recently used first, never-used last. */
export function tokenUses(tokens: readonly TokenSummary[], nowMs: number): TokenUse[] {
  return tokens
    .map(
      (t): TokenUse => ({
        id: t.id,
        name: t.name,
        lastUsedAt: t.lastUsedAt,
        status:
          t.revokedAt !== null ? 'Revoked' : Date.parse(t.expiresAt) <= nowMs ? 'Expired' : null,
      }),
    )
    .sort((a, b) =>
      a.lastUsedAt === b.lastUsedAt
        ? 0
        : a.lastUsedAt === null
          ? 1
          : b.lastUsedAt === null
            ? -1
            : Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt),
    )
}
