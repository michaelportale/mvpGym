import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http, { type IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { APP_BUILDS, CATALOGUE, trainingMutations, type Unit } from '@mvpgym/core'
import { z } from 'zod'
import { createAccountTime } from './account-time.ts'
import { createAgentReview } from './agent-review.ts'
import { listAudit } from './audit.ts'
import { createAuth, OWNER_ACTIONS, requireAction } from './auth.ts'
import { createCardBuilder } from './card-builder.ts'
import { clientKey } from './client-key.ts'
import { createFriends } from './friends.ts'
import { HttpError, readJson, sendJson, sendJsonBytes } from './http.ts'
import { openApi } from './openapi.ts'
import { createPasskeys } from './passkeys.ts'
import { stillFile } from './stills.ts'
import { pullChanges, pushMutations } from './sync.ts'
import { createTokens } from './tokens.ts'
import { createWhoop, dayRange, type WhoopOptions } from './whoop.ts'
import {
  acceptFriendBody,
  auditPageLimit,
  createTokenBody,
  defaultPage,
  loginBody,
  mutationBody,
  pushBody,
  setupBody,
  signupBody,
  verifyLoginBody,
  verifyRegistrationBody,
  whoopCompleteBody,
} from './wire.ts'

export const DEFAULT_UNIT: Unit = 'kg'
export interface AppOptions {
  db: DatabaseSync
  version: string
  passkeys?: { rpId: string; origin: string }
  /** Where scripts/fetch-stills.ts put the exercise stills; absent means none are served. */
  stillsDir?: string
  /** In-app sign-up is open below this many accounts; absent means closed. */
  signupAccountLimit?: number | undefined
  /** WHOOP settings and transport; absent or null config means WHOOP routes answer 503. */
  whoop?: WhoopOptions
  /** Each account's share of the server's time; given only by tests. */
  accountTime?: ReturnType<typeof createAccountTime>
  /** Called once the closed server no longer uses the database from any thread. */
  onClosed?: () => void
}

/** The one ID segment of `/v1/<collection>/<id>[/<action>]`, or null when the path differs. */
function pathId(pathname: string, collection: string, action = ''): string | null {
  const match = new RegExp(`^/v1/${collection}/([A-Za-z0-9_-]{1,64})${action}$`).exec(pathname)
  return match?.[1] ?? null
}

function pageLimit(params: URLSearchParams, fallback: number, max: number): number {
  const values = params.getAll('limit')
  if ([...params.keys()].some((key) => key !== 'limit') || values.length > 1)
    throw new HttpError(400, 'invalid_input')
  if (values.length === 0) return fallback
  const limit = /^[1-9]\d{0,3}$/.test(values[0] ?? '') ? Number(values[0]) : 0
  if (limit < 1 || limit > max) throw new HttpError(400, 'invalid_input')
  return limit
}

function pageNumber(params: URLSearchParams, name: string, fallback: number): number {
  const values = params.getAll(name)
  if (values.length === 0) return fallback
  if (values.length !== 1 || !/^(0|[1-9]\d*)$/.test(values[0] ?? ''))
    throw new HttpError(400, 'invalid_cursor_or_limit')
  return Number(values[0])
}

function clientOf(req: IncomingMessage): string {
  return clientKey(req.socket.remoteAddress, req.headers['x-forwarded-for'])
}

/** Requests one visitor may have open at once. The phone app needs a few, plus exercise stills. */
export const MAX_OPEN_REQUESTS = 32
/** Beyond this many connections new ones are dropped, whoever they are from. */
const MAX_CONNECTIONS = 2048

const jsonBytes = (body: unknown) => Buffer.from(JSON.stringify(body))

async function sendStill(res: http.ServerResponse, file: string | null): Promise<void> {
  let body: Buffer
  try {
    if (file === null) throw new HttpError(404, 'not_found')
    body = await readFile(file)
  } catch (error) {
    if (error instanceof HttpError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, 'not_found')
    throw error
  }
  res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': body.length })
  res.end(body)
}

export function createApp({
  db,
  version,
  passkeys: config,
  stillsDir,
  whoop: whoopOptions,
  signupAccountLimit,
  accountTime: timed = createAccountTime(),
  onClosed = () => {},
}: AppOptions): http.Server {
  const historyId = randomUUID()
  const auth = createAuth(db, Date.now, { signupAccountLimit })
  const tokens = createTokens(db)
  const review = createAgentReview(db)
  const cardBuilder = createCardBuilder(db, timed.charge)
  const friends = createFriends(db, Date.now, cardBuilder.build)
  const passkeys = config && createPasskeys(db, auth, config)
  const whoop = createWhoop(db, whoopOptions ?? { config: null })
  // Built once: every reader shares these bytes, however many ask at the same time.
  const spec = jsonBytes(openApi(Boolean(passkeys)))
  const catalogue = jsonBytes({ exercises: CATALOGUE })
  const knownMutations = new Set<string>(trainingMutations.map((m) => m.name))
  /** The actor of a request that may take long, once it is the account's turn: checked again after. */
  async function actorInTurn(req: IncomingMessage, action?: string) {
    await timed.turn(actorFor(req, action).userId)
    // The client gave up while it waited: nothing is done for an answer nobody reads.
    if (req.socket.destroyed) throw new HttpError(429, 'too_many_requests')
    return actorFor(req, action)
  }
  function actorFor(req: IncomingMessage, action?: string) {
    const bearer = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null
    const actor = auth.authenticate(bearer)
    if (action) requireAction(actor, action)
    return actor
  }

  async function route(req: IncomingMessage, res: http.ServerResponse) {
    const target = req.url ?? '/'
    if (!target.startsWith('/') || target.startsWith('//')) throw new HttpError(400, 'invalid_url')
    const parsed = URL.parse(target, 'http://localhost')
    if (parsed === null) throw new HttpError(400, 'invalid_url')
    const { pathname, searchParams } = parsed
    const path = `${req.method} ${pathname}`
    switch (path) {
      case 'GET /health':
        try {
          db.prepare('SELECT 1').get()
        } catch {
          return sendJson(res, 503, { ok: false, db: 'error' })
        }
        return sendJson(res, 200, { ok: true, version, db: 'ok', unit: DEFAULT_UNIT })
      case 'GET /openapi.json':
        return sendJsonBytes(res, spec)
      case 'GET /v1/catalogue':
        actorFor(req, 'training:read')
        return sendJsonBytes(res, catalogue)
      case 'POST /v1/auth/login': {
        const body = loginBody.parse(await readJson(req))
        return sendJson(res, 200, await auth.login(body, clientOf(req)))
      }
      case 'POST /v1/auth/setup': {
        const body = setupBody.parse(await readJson(req))
        return sendJson(res, 200, await auth.setUp(body, clientOf(req)))
      }
      case 'POST /v1/auth/signup': {
        const body = signupBody.parse(await readJson(req))
        return sendJson(res, 200, await auth.signUp(body, clientOf(req)))
      }
      case 'POST /v1/auth/logout':
        auth.logout(actorFor(req, 'session:manage'))
        res.writeHead(204).end()
        return
      case 'GET /v1/sync/pull': {
        const actor = await actorInTurn(req)
        if ([...searchParams.keys()].some((k) => k !== 'cursor' && k !== 'limit'))
          throw new HttpError(400, 'invalid_cursor_or_limit')
        const cursor = pageNumber(searchParams, 'cursor', 0)
        const limit = pageNumber(searchParams, 'limit', defaultPage)
        const page = timed(actor.userId, () =>
          jsonBytes({ historyId, app: APP_BUILDS, ...pullChanges(db, actor, cursor, limit) }),
        )
        return sendJsonBytes(res, page)
      }
      case 'POST /v1/sync/push': {
        actorFor(req)
        const { mutations } = pushBody.parse(await readJson(req))
        const actor = await actorInTurn(req)
        const receipts = timed(actor.userId, () => pushMutations(db, actor, mutations))
        return sendJson(res, 200, { historyId, receipts })
      }
    }
    if (req.method === 'POST' && pathname.startsWith('/v1/mutations/')) {
      const name = pathname.slice('/v1/mutations/'.length)
      if (!knownMutations.has(name)) throw new HttpError(404, 'not_found')
      actorFor(req)
      const body = mutationBody.parse(await readJson(req))
      const actor = await actorInTurn(req)
      const [receipt] = timed(actor.userId, () => pushMutations(db, actor, [{ ...body, name }]))
      return sendJson(res, 200, receipt)
    }
    if (req.method === 'GET' && pathname.startsWith('/v1/exercise-images/')) {
      actorFor(req, 'training:read')
      const match = /^\/v1\/exercise-images\/([A-Za-z0-9_-]{1,64})\/(\d)$/.exec(pathname)
      const [, id, frame] = match ?? []
      const file =
        stillsDir === undefined || id === undefined || frame === undefined
          ? null
          : stillFile(stillsDir, id, frame)
      return sendStill(res, file)
    }
    switch (path) {
      case 'GET /v1/me': {
        const actor = actorFor(req)
        return sendJson(
          res,
          200,
          actor.kind === 'token'
            ? { userId: actor.userId, kind: 'token', tokenId: actor.tokenId, scopes: actor.scopes }
            : { userId: actor.userId, kind: 'session', scopes: [...OWNER_ACTIONS] },
        )
      }
      case 'POST /v1/tokens': {
        actorFor(req, 'tokens:manage')
        const body = createTokenBody.parse(await readJson(req))
        return sendJson(res, 201, tokens.create(actorFor(req, 'tokens:manage'), body))
      }
      case 'GET /v1/tokens':
        return sendJson(res, 200, { tokens: tokens.list(actorFor(req, 'tokens:manage')) })
      case 'GET /v1/sessions':
        return sendJson(res, 200, { sessions: auth.listSessions(actorFor(req, 'session:manage')) })
      case 'GET /v1/agent-mutations': {
        const actor = await actorInTurn(req, 'agents:review')
        const limit = pageLimit(searchParams, 50, auditPageLimit)
        const listed = timed(actor.userId, () =>
          jsonBytes({ mutations: review.list(actor, limit) }),
        )
        return sendJsonBytes(res, listed)
      }
      case 'POST /v1/friends/codes': {
        const actor = actorFor(req, 'friends:manage')
        return sendJson(
          res,
          201,
          timed(actor.userId, () => friends.createCode(actor)),
        )
      }
      case 'POST /v1/friends/accept': {
        actorFor(req, 'friends:manage')
        const { code } = acceptFriendBody.parse(await readJson(req))
        const actor = actorFor(req, 'friends:manage')
        return sendJson(
          res,
          200,
          timed(actor.userId, () => friends.accept(actor, code)),
        )
      }
      case 'GET /v1/friends/cards': {
        const actor = actorFor(req, 'friends:manage')
        timed(actor.userId, () => {}) // refused here, before any building, while over its share
        const [cards, own] = await Promise.all([friends.cards(actor), friends.ownCard(actor)])
        actorFor(req, 'friends:manage') // still signed in after the wait
        return sendJson(res, 200, { friends: cards, own })
      }
      case 'GET /v1/audit': {
        const actor = actorFor(req, 'audit:read')
        const limit = pageLimit(searchParams, 50, auditPageLimit)
        const events = listAudit(db, actor.userId, limit).map(({ seq, at, kind, detail }) => ({
          seq,
          at,
          kind,
          detail,
        }))
        return sendJson(res, 200, { events })
      }
      // WHOOP is the owner's own session only: no agent token scope reaches these routes.
      case 'GET /v1/whoop/status':
        return sendJson(res, 200, whoop.status(actorFor(req, 'whoop:manage').userId))
      case 'POST /v1/whoop/connect':
        return sendJson(res, 200, whoop.connect(actorFor(req, 'whoop:manage').userId))
      case 'GET /v1/whoop/callback':
        return whoop.callback(searchParams, res)
      case 'POST /v1/whoop/complete': {
        const actor = actorFor(req, 'whoop:manage')
        if (!whoop.configured) throw new HttpError(503, 'whoop_not_configured')
        const { code, state } = whoopCompleteBody.parse(await readJson(req))
        const signedIn = () => void actorFor(req, 'whoop:manage')
        return sendJson(res, 200, await whoop.complete(actor.userId, code, state, signedIn))
      }
      case 'POST /v1/whoop/disconnect':
        await whoop.disconnect(actorFor(req, 'whoop:manage').userId)
        res.writeHead(204).end()
        return
      case 'GET /v1/whoop/days': {
        const actor = actorFor(req, 'whoop:manage')
        if (!whoop.configured) throw new HttpError(503, 'whoop_not_configured')
        const { from, to } = dayRange(searchParams)
        const days = await whoop.days(actor.userId, from, to)
        actorFor(req, 'whoop:manage') // still signed in after the wait
        return sendJson(res, 200, { days })
      }
      case 'GET /v1/whoop/workouts': {
        const actor = actorFor(req, 'whoop:manage')
        if (!whoop.configured) throw new HttpError(503, 'whoop_not_configured')
        const { from, to } = dayRange(searchParams)
        const workouts = await whoop.workouts(actor.userId, from, to)
        actorFor(req, 'whoop:manage')
        return sendJson(res, 200, { workouts })
      }
    }
    if (req.method === 'DELETE' && pathname.startsWith('/v1/tokens/')) {
      const actor = actorFor(req, 'tokens:manage')
      tokens.revoke(actor, pathId(pathname, 'tokens') ?? '')
      res.writeHead(204).end()
      return
    }
    if (req.method === 'DELETE' && pathname.startsWith('/v1/friends/')) {
      const actor = actorFor(req, 'friends:manage')
      friends.end(actor, pathId(pathname, 'friends') ?? '')
      res.writeHead(204).end()
      return
    }
    if (req.method === 'DELETE' && pathname.startsWith('/v1/sessions/')) {
      const actor = actorFor(req, 'session:manage')
      auth.revokeSession(actor, pathId(pathname, 'sessions') ?? '')
      res.writeHead(204).end()
      return
    }
    if (req.method === 'POST' && pathname.startsWith('/v1/agent-mutations/')) {
      const actor = await actorInTurn(req, 'agents:review')
      const id = pathId(pathname, 'agent-mutations', '/revert')
      if (id === null) throw new HttpError(404, 'not_found')
      return sendJson(
        res,
        200,
        timed(actor.userId, () => review.revert(actor, id)),
      )
    }
    if (passkeys) {
      switch (path) {
        case 'POST /v1/auth/passkeys/register/options':
          return sendJson(
            res,
            200,
            await passkeys.registrationOptions(actorFor(req, 'passkeys:manage')),
          )
        case 'POST /v1/auth/passkeys/register/verify': {
          actorFor(req, 'passkeys:manage')
          const { ceremonyId, response } = verifyRegistrationBody.parse(await readJson(req))
          return sendJson(
            res,
            200,
            await passkeys.register(actorFor(req, 'passkeys:manage'), ceremonyId, response),
          )
        }
        case 'POST /v1/auth/passkeys/login/options':
          return sendJson(res, 200, await passkeys.authenticationOptions())
        case 'POST /v1/auth/passkeys/login/verify': {
          const { ceremonyId, response, device } = verifyLoginBody.parse(await readJson(req))
          return sendJson(res, 200, await passkeys.login(ceremonyId, response, device))
        }
      }
    }
    throw new HttpError(404, 'not_found')
  }

  const open = new Map<string, number>()
  /** Counts a request against its visitor until its connection is done with it. */
  function admit(req: IncomingMessage, res: http.ServerResponse): boolean {
    const client = clientOf(req)
    const count = open.get(client) ?? 0
    if (count >= MAX_OPEN_REQUESTS) return false
    open.set(client, count + 1)
    res.once('close', () => {
      const left = (open.get(client) ?? 1) - 1
      if (left > 0) open.set(client, left)
      else open.delete(client)
    })
    return true
  }

  const server = http.createServer({ connectionsCheckingInterval: 5_000 }, (req, res) => {
    res.setHeader('cache-control', 'no-store')
    if (!admit(req, res)) return sendJson(res, 429, { error: 'too_many_requests' })
    void route(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        const body =
          error.code === 'invalid_cursor'
            ? { error: error.code, historyId }
            : { error: error.code, ...error.detail }
        return sendJson(res, error.status, body)
      }
      if (error instanceof z.ZodError) return sendJson(res, 400, { error: 'invalid_input' })
      console.error('mvpGym could not complete an HTTP request')
      return sendJson(res, 500, { error: 'internal_error' })
    })
  })
  // A client that sends or reads too slowly is cut off, so it cannot hold memory for nothing. The
  // idle time leaves room for a WHOOP request, which makes several calls of up to 10 seconds.
  server.maxConnections = MAX_CONNECTIONS
  server.headersTimeout = 15_000
  server.requestTimeout = 30_000
  server.setTimeout(120_000)
  server.on('close', () => void cardBuilder.close().then(onClosed))
  return server
}
