// Settings > Sessions and devices (F16): the owner's own signed-in sessions over the HTTP API.
// Signing out this device here also clears its token on the phone.
import type { Api } from '../../api/api-client.ts'
import { failureWords, type Outcome } from '../../api/api-words.ts'

export interface DeviceSession {
  id: string
  device: string
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  current: boolean
}

export async function listSessions(
  api: Api,
): Promise<{ kind: 'ok'; sessions: DeviceSession[] } | { kind: 'failed'; message: string }> {
  const result = await api.get('/v1/sessions')
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const list = (result.body as { sessions?: unknown } | null)?.sessions
  const sessions = (Array.isArray(list) ? list : []).flatMap((value): DeviceSession[] => {
    const s = value as Record<string, unknown>
    if (
      typeof s?.id !== 'string' ||
      typeof s.device !== 'string' ||
      typeof s.createdAt !== 'string' ||
      typeof s.expiresAt !== 'string'
    )
      return []
    return [
      {
        id: s.id,
        device: s.device,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        lastUsedAt: typeof s.lastUsedAt === 'string' ? s.lastUsedAt : null,
        current: s.current === true,
      },
    ]
  })
  const used = (s: DeviceSession) => s.lastUsedAt ?? s.createdAt
  sessions.sort((a, b) =>
    a.current !== b.current ? (a.current ? -1 : 1) : used(a) < used(b) ? 1 : -1,
  )
  return { kind: 'ok', sessions }
}

export async function revokeSession(
  api: Api,
  session: DeviceSession,
  signOutHere: () => void,
): Promise<Outcome> {
  const result = await api.del(`/v1/sessions/${encodeURIComponent(session.id)}`)
  if (result.kind === 'refused' && result.status === 404)
    return { kind: 'failed', message: 'That session was already signed out.' }
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  if (session.current) signOutHere()
  return { kind: 'done' }
}
