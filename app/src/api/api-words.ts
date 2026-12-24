// Plain words for an owner API call that did not go through (F1: no raw codes on screen).
import type { ApiResult } from './api-client.ts'

export type Outcome = { kind: 'done' } | { kind: 'failed'; message: string }

const REFUSED: Readonly<Record<string, string>> = {
  too_many_tokens: 'You already have 20 live tokens. Revoke one first.',
  revert_conflict:
    'Not undone: you or another change edited this since the agent did, so undoing it would lose that work.',
  already_reverted: 'This change was already undone.',
  not_found: 'That is no longer on the server.',
  too_many_requests: 'Not done: the server is busy. Wait a moment and try again.',
  too_many_attempts: 'Not done: too many tries. Wait a while and try again.',
  storage_full:
    'Not done: server storage is full. Ask the server operator for more space, then try again.',
}

export function failureWords(result: Exclude<ApiResult, { kind: 'ok' }>): string {
  if (result.kind === 'offline') return "Can't reach the server. Try again when you're online."
  if (result.kind === 'signed_out') return 'Sign in again to do this.'
  return (result.code !== null && REFUSED[result.code]) || 'The server refused this.'
}

export function outcomeOf(result: ApiResult): Outcome {
  return result.kind === 'ok' ? { kind: 'done' } : { kind: 'failed', message: failureWords(result) }
}
