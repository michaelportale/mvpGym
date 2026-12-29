// The Today agent-change banner: a read-only notice of agent writes the owner has not looked at
// yet, from the server's change feed (GET /v1/agent-mutations, owner session only). Review and
// revert come later; "seen" is a device-local mark of the newest change shown.
import type { FetchLike } from '@mvpgym/core'

export interface AgentChange {
  id: string
  name: string
  tokenName: string | null
  appliedSeq: number
  revertedAt: string | null
}

/** Changes listed per request; the banner only needs the newest. */
export const AGENT_FEED_LIMIT = 50

/** The newest agent changes, or null when signed out, offline or refused. Never throws. */
export async function fetchAgentChanges(deps: {
  /** Read per request, so a server change applies at once. */
  baseUrl: () => string
  /** The token for this exact request address (the session-tokens choke point). */
  token: (url: string) => string | null
  fetch: FetchLike
}): Promise<AgentChange[] | null> {
  const url = `${deps.baseUrl().replace(/\/+$/, '')}/v1/agent-mutations?limit=${AGENT_FEED_LIMIT}`
  const token = deps.token(url)
  if (token === null) return null
  try {
    const res = await deps.fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    })
    if (res.status !== 200) return null
    const body = (await res.json()) as { mutations?: unknown }
    if (!Array.isArray(body.mutations)) return null
    return body.mutations.flatMap((m: Record<string, unknown>) =>
      typeof m.id === 'string' && typeof m.name === 'string' && typeof m.appliedSeq === 'number'
        ? [
            {
              id: m.id,
              name: m.name,
              tokenName: typeof m.tokenName === 'string' ? m.tokenName : null,
              appliedSeq: m.appliedSeq,
              revertedAt: typeof m.revertedAt === 'string' ? m.revertedAt : null,
            },
          ]
        : [],
    )
  } catch {
    return null
  }
}

/** A proposal changes nothing, and Today lists it on its own; approving one is the owner's doing. */
const NOT_CHANGES: readonly string[] = ['proposeChange', 'decideProposal']

/** "Coach changed 2 things since you last looked." for unseen, unreverted changes; else null. */
export function agentBanner(
  changes: readonly AgentChange[],
  seenSeq: number,
): { text: string; latestSeq: number } | null {
  const unseen = changes.filter(
    (c) => c.appliedSeq > seenSeq && c.revertedAt === null && !NOT_CHANGES.includes(c.name),
  )
  if (unseen.length === 0) return null
  const names = new Set(unseen.map((c) => c.tokenName))
  const [only] = names
  const who = names.size > 1 ? 'Agents' : (only ?? 'An agent')
  const things = unseen.length === 1 ? '1 thing' : `${unseen.length} things`
  return {
    text: `${who} changed ${things} since you last looked.`,
    latestSeq: Math.max(...unseen.map((c) => c.appliedSeq)),
  }
}
