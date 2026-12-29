import { readFileSync } from 'node:fs'
import { MAX_REASON_LENGTH, MUTATION_ERRORS, SYNCED_TABLES, trainingMutations } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openApi } from './openapi.ts'
import {
  createTokenBody,
  defaultPage,
  loginBody,
  maxBatch,
  maxPage,
  mutationId,
  setupBody,
  verifyLoginBody,
  verifyRegistrationBody,
  whoopCompleteBody,
} from './wire.ts'

const json = 'application/json'
const secure = [{ bearerAuth: [] }]
const id = z.toJSONSchema(mutationId, { io: 'input' })

describe('OpenAPI', () => {
  it('is titled with the product name', () => {
    expect(openApi(false).info.title).toBe('mvpGym API')
  })

  it('documents every fixed route the app serves', () => {
    const source = readFileSync(new URL('./app.ts', import.meta.url), 'utf8')
    const routes = [...source.matchAll(/case '(GET|POST|DELETE) (\/[^']*)'/g)]
    expect(routes.length).toBeGreaterThan(10)
    const doc = openApi(true)
    for (const [, method, path] of routes) {
      const operations = doc.paths[path as string] as Record<string, unknown> | undefined
      expect(operations?.[(method as string).toLowerCase()], `${method} ${path}`).toBeDefined()
    }
  })

  it('documents a JSON 429 on every operation, and 507 on every write that is billed', () => {
    for (const passkeys of [true, false]) {
      const { paths } = openApi(passkeys)
      const error = { $ref: '#/components/schemas/Error' }
      for (const [path, item] of Object.entries(paths))
        for (const [method, { responses }] of Object.entries(item))
          expect(responses[429]?.content?.[json]?.schema, `${method} ${path}`).toEqual(error)
      const billed = Object.entries(paths)
        .filter(([, item]) => item.post?.responses[507] !== undefined)
        .map(([path]) => path)
      expect(billed.sort()).toEqual(
        [
          '/v1/agent-mutations/{id}/revert',
          '/v1/sync/push',
          ...trainingMutations.map(({ name }) => `/v1/mutations/${name}`),
        ].sort(),
      )
    }
  })

  it('describes protected and public operations with unique operation IDs', () => {
    const doc = openApi(false)
    expect(doc.openapi).toMatch(/^3\.1\./)
    expect(doc.components.securitySchemes.bearerAuth).toEqual({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'opaque',
    })

    const paths = doc.paths
    expect(paths['/health']?.get?.security).toEqual([])
    expect(paths['/openapi.json']?.get?.security).toEqual([])
    expect(paths['/v1/auth/login']?.post?.security).toEqual([])
    expect(paths['/v1/catalogue']?.get).toMatchObject({
      security: secure,
      responses: {
        200: {
          headers: { 'Cache-Control': { schema: { type: 'string', const: 'no-store' } } },
          content: {
            [json]: {
              schema: {
                required: ['exercises'],
                properties: {
                  exercises: { items: { $ref: '#/components/schemas/CatalogueExercise' } },
                },
              },
            },
          },
        },
      },
    })
    expect(doc.components.schemas.CatalogueExercise).toMatchObject({
      properties: { id: { type: 'string' }, source: { type: 'string', const: 'catalogue' } },
    })
    expect(paths['/v1/auth/logout']?.post).toMatchObject({
      security: secure,
      responses: { 204: { description: expect.any(String) } },
    })
    expect(paths['/v1/auth/logout']?.post?.responses[204]?.content).toBeUndefined()

    const ids = Object.values(paths)
      .flatMap((path) => Object.values(path))
      .map(({ operationId }) => operationId)
    expect(ids).toHaveLength(new Set(ids).size)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-zA-Z]+$/)
  })

  it('derives every direct and queued mutation input from the runtime registry', () => {
    const doc = openApi(false)
    const queued = doc.paths['/v1/sync/push']?.post
    expect(queued?.security).toEqual(secure)
    const request = queued?.requestBody?.content[json].schema
    const { $schema: _dialect, ...idProperty } = id
    // Nested property schemas use the OpenAPI document's dialect.
    expect(request?.properties?.mutations).toMatchObject({
      minItems: 1,
      maxItems: maxBatch,
      items: {
        oneOf: trainingMutations.map(({ name }) =>
          expect.objectContaining({
            required: expect.arrayContaining(['id', 'name', 'args']),
            properties: expect.objectContaining({
              id: idProperty,
              name: { type: 'string', const: name },
              args: { $ref: `#/components/schemas/${name}Args` },
            }),
          }),
        ),
      },
    })
    expect(JSON.stringify(request?.properties?.mutations)).not.toContain('"$schema"')
    expect(queued?.responses[200]?.content?.[json].schema).toMatchObject({
      required: ['historyId', 'receipts'],
      properties: {
        historyId: { type: 'string', minLength: 1 },
        receipts: { items: { $ref: '#/components/schemas/MutationReceipt' } },
      },
    })

    for (const definition of trainingMutations) {
      const name = definition.name
      expect(doc.components.schemas[`${name}Args`]).toEqual(definition.inputSchema())
      expect(doc.paths[`/v1/mutations/${name}`]?.post).toMatchObject({
        operationId: name,
        security: secure,
        requestBody: {
          required: true,
          content: {
            [json]: {
              schema: {
                additionalProperties: false,
                properties: { id: idProperty, args: { $ref: `#/components/schemas/${name}Args` } },
                required: expect.arrayContaining(['id', 'args']),
              },
            },
          },
        },
        responses: {
          200: {
            content: { [json]: { schema: { $ref: '#/components/schemas/MutationReceipt' } } },
          },
          409: { description: expect.any(String) },
        },
      })
    }

    expect(doc.components.schemas.MutationReceipt).toMatchObject({
      required: ['id', 'appliedSeq', 'result'],
      properties: {
        id: idProperty,
        appliedSeq: { type: 'integer', minimum: 1 },
        result: { required: ['id'], properties: { id: { anyOf: [idProperty, { type: 'null' }] } } },
      },
    })
  })

  it('describes sync pagination, put rows and delete tombstones', () => {
    const doc = openApi(false)
    const pull = doc.paths['/v1/sync/pull']?.get
    expect(pull?.security).toEqual(secure)
    expect(pull?.parameters).toMatchObject([
      { name: 'cursor', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
      {
        name: 'limit',
        in: 'query',
        schema: { type: 'integer', minimum: 1, maximum: maxPage, default: defaultPage },
      },
    ])
    expect(pull?.responses[200]?.content?.[json].schema).toMatchObject({
      required: ['historyId', 'app', 'cursor', 'hasMore', 'changes'],
      properties: {
        historyId: { type: 'string', minLength: 1 },
        changes: {
          items: {
            oneOf: expect.arrayContaining([
              expect.objectContaining({
                required: ['table', 'id', 'op', 'row'],
                properties: expect.objectContaining({
                  table: { type: 'string', const: 'sets' },
                  op: { type: 'string', const: 'put' },
                  row: { $ref: '#/components/schemas/SetRow' },
                }),
              }),
              expect.objectContaining({
                required: ['table', 'id', 'op', 'row'],
                properties: expect.objectContaining({
                  table: { type: 'string', const: 'settings' },
                  op: { type: 'string', const: 'put' },
                  row: { $ref: '#/components/schemas/SettingsRow' },
                }),
              }),
              ...[
                ['exercises', 'ExerciseRow'],
                ['routines', 'RoutineRow'],
                ['stations', 'StationRow'],
                ['supplements', 'SupplementRow'],
              ].map(([table, schema]) =>
                expect.objectContaining({
                  required: expect.arrayContaining([
                    'table',
                    'id',
                    'op',
                    'deletedAt',
                    'archivedRow',
                  ]),
                  properties: expect.objectContaining({
                    table: { type: 'string', const: table },
                    archivedRow: { $ref: `#/components/schemas/${schema}` },
                  }),
                }),
              ),
              expect.objectContaining({
                required: ['table', 'id', 'op', 'deletedAt'],
                properties: expect.objectContaining({
                  op: { type: 'string', const: 'delete' },
                  deletedAt: { type: 'string', format: 'date-time' },
                }),
              }),
            ]),
          },
        },
      },
    })
    expect(doc.components.schemas.SettingsRow).toMatchObject({
      required: ['id', 'displayName', 'unit'],
      properties: { unit: { type: 'string', enum: ['kg', 'lb'] } },
    })
    expect(doc.components.schemas.ExerciseRow).toMatchObject({
      required: expect.arrayContaining(['source']),
      properties: { source: { type: 'string', const: 'custom' } },
    })
  })

  it('describes a put change for every synced table and never deletes per-user rows', () => {
    const doc = openApi(false)
    const schema = doc.paths['/v1/sync/pull']?.get?.responses[200]?.content?.[json].schema
    if (!schema) throw new Error('pull has no response schema')
    const items = (
      schema as {
        properties: { changes: { items: { oneOf: { properties: Record<string, unknown> }[] } } }
      }
    ).properties.changes.items.oneOf
    const puts = items
      .filter(({ properties }) => (properties.op as { const?: string }).const === 'put')
      .map(({ properties }) => (properties.table as { const: string }).const)
    expect(puts.sort()).toEqual([...SYNCED_TABLES].sort())
    const plain = items.find(({ properties }) => 'enum' in (properties.table as object))
    if (!plain) throw new Error('no plain tombstone schema')
    expect((plain.properties.table as { enum: string[] }).enum.sort()).toEqual(
      [
        'cardio_sessions',
        'goals',
        'gyms',
        'measurements',
        'nutrition_days',
        'plan_versions',
        'proposals',
        'routine_items',
        'sets',
        'weigh_ins',
        'workouts',
      ].sort(),
    )
    // Rows stored before a defaulted field existed may omit it, so it is not required.
    expect(doc.components.schemas.SetRow).toMatchObject({
      required: expect.not.arrayContaining(['parentId', 'side', 'group', 'stationId']),
    })
  })

  it('documents the login input, session response and bounded error formats', () => {
    const doc = openApi(false)
    const operation = doc.paths['/v1/auth/login']?.post
    expect(operation?.requestBody?.content[json].schema).toEqual(
      z.toJSONSchema(loginBody, { io: 'input' }),
    )
    expect(operation?.responses[200]?.content?.[json].schema).toEqual({
      $ref: '#/components/schemas/Session',
    })
    expect(doc.components.schemas.Session).toMatchObject({
      required: ['token', 'expiresAt', 'userId'],
      additionalProperties: false,
    })
    expect(operation?.responses[429]?.content?.[json].schema).toEqual({
      $ref: '#/components/schemas/Error',
    })
    expect(doc.components.schemas.Error).toEqual({
      type: 'object',
      properties: {
        error: { type: 'string', description: expect.stringContaining('409') },
        scope: { type: 'string', description: expect.any(String) },
        table: { type: 'string', description: expect.any(String) },
        rowId: { type: 'string', description: expect.any(String) },
      },
      required: ['error'],
      additionalProperties: false,
    })
  })

  it('documents sign-up as public, closed by default, with its own refusals', () => {
    const operation = openApi(false).paths['/v1/auth/signup']?.post
    expect(operation?.security).toEqual([])
    const request = operation?.requestBody?.content[json].schema
    expect([...(request?.required ?? [])].sort()).toEqual(
      ['device', 'displayName', 'login', 'password', 'unit'].sort(),
    )
    expect(request?.properties?.password).toMatchObject({ minLength: 15, maxLength: 1024 })
    for (const status of [400, 403, 409, 429])
      expect(operation?.responses[status]?.content?.[json].schema, String(status)).toEqual({
        $ref: '#/components/schemas/Error',
      })
    expect(operation?.description).toMatch(/403 signup_closed/)
  })

  it('documents account setup as a public operation with the session and errors of login', () => {
    const doc = openApi(false)
    const operation = doc.paths['/v1/auth/setup']?.post
    expect(operation?.operationId).toBe('setUpAccount')
    expect(operation?.security).toEqual([])
    expect(operation?.requestBody?.content[json].schema).toEqual(
      z.toJSONSchema(setupBody, { io: 'input' }),
    )
    const request = operation?.requestBody?.content[json].schema
    expect([...(request?.required ?? [])].sort()).toEqual(['code', 'device', 'login', 'password'])
    expect(request).toMatchObject({
      additionalProperties: false,
      properties: { code: { type: 'string', minLength: 1, maxLength: 32 } },
    })
    expect(operation?.responses[200]?.content?.[json].schema).toEqual({
      $ref: '#/components/schemas/Session',
    })
    for (const status of [400, 401, 429])
      expect(operation?.responses[status]?.content?.[json].schema, String(status)).toEqual({
        $ref: '#/components/schemas/Error',
      })
    // The password limits are setup's own, not login's: what the server refuses, the schema says.
    expect(request?.properties?.password).toMatchObject({
      type: 'string',
      minLength: 15,
      maxLength: 1024,
      description: expect.stringMatching(/1,024 UTF-8 bytes/),
    })
    expect(operation?.description).toMatch(/at least 15 characters/)
    expect(operation?.description).toMatch(/1,024 UTF-8 bytes/)
    expect(operation?.description).toMatch(/400 invalid_input/)
    expect(doc.paths['/v1/auth/login']?.post?.requestBody?.content[json].schema).toMatchObject({
      properties: { password: { minLength: 1, maxLength: 1024 } },
    })
    // It says what the code is and that a refusal never tells which part was wrong.
    expect(operation?.description).toMatch(/setup code/)
    expect(operation?.description).toMatch(/401/)
  })

  it('includes passkey operations only when configured', () => {
    const off = openApi(false).paths
    expect(Object.keys(off).some((path) => path.startsWith('/v1/auth/passkeys/'))).toBe(false)
    const on = openApi(true).paths
    const prefix = '/v1/auth/passkeys'
    const registerOptions = on[`${prefix}/register/options`]?.post
    const loginOptions = on[`${prefix}/login/options`]?.post
    expect(registerOptions?.security).toEqual(secure)
    expect(loginOptions?.security).toEqual([])
    for (const operation of [registerOptions, loginOptions]) {
      expect(operation?.requestBody).toBeUndefined()
      expect(operation?.responses[200]?.content?.[json].schema).toMatchObject({
        required: ['ceremonyId', 'options'],
      })
    }

    const registration = on[`${prefix}/register/verify`]?.post
    expect(registration?.security).toEqual(secure)
    expect(registration?.requestBody?.content[json].schema).toEqual(
      z.toJSONSchema(verifyRegistrationBody, { io: 'input' }),
    )
    expect(registration?.responses[200]?.content?.[json].schema).toMatchObject({
      required: ['registered'],
      properties: { registered: { type: 'boolean', const: true } },
    })
    const login = on[`${prefix}/login/verify`]?.post
    expect(login?.security).toEqual([])
    expect(login?.requestBody?.content[json].schema).toEqual(
      z.toJSONSchema(verifyLoginBody, { io: 'input' }),
    )
    expect(login?.responses[200]?.content?.[json].schema).toEqual({
      $ref: '#/components/schemas/Session',
    })
  })

  it('documents every route the server serves, and nothing else', () => {
    const paths = Object.keys(openApi(false).paths).filter((p) => !p.startsWith('/v1/mutations/'))
    expect(paths.sort()).toEqual(
      [
        '/health',
        '/openapi.json',
        '/v1/catalogue',
        '/v1/auth/login',
        '/v1/auth/setup',
        '/v1/auth/signup',
        '/v1/auth/logout',
        '/v1/sync/push',
        '/v1/sync/pull',
        '/v1/tokens',
        '/v1/tokens/{id}',
        '/v1/sessions',
        '/v1/sessions/{id}',
        '/v1/agent-mutations',
        '/v1/agent-mutations/{id}/revert',
        '/v1/audit',
        '/v1/me',
        '/v1/exercise-images/{id}/{frame}',
        '/v1/friends/codes',
        '/v1/friends/accept',
        '/v1/friends/{id}',
        '/v1/friends/cards',
        '/v1/whoop/status',
        '/v1/whoop/connect',
        '/v1/whoop/callback',
        '/v1/whoop/complete',
        '/v1/whoop/disconnect',
        '/v1/whoop/days',
        '/v1/whoop/workouts',
      ].sort(),
    )
  })

  it('documents the WHOOP routes as session-only, with a public HTML callback', () => {
    const paths = openApi(false).paths as Record<
      string,
      Record<
        string,
        { security: unknown; responses: Record<number, unknown>; description?: string }
      >
    >
    for (const [path, method] of [
      ['/v1/whoop/status', 'get'],
      ['/v1/whoop/connect', 'post'],
      ['/v1/whoop/complete', 'post'],
      ['/v1/whoop/disconnect', 'post'],
      ['/v1/whoop/days', 'get'],
      ['/v1/whoop/workouts', 'get'],
    ] as const) {
      const op = paths[path]?.[method]
      expect(op?.security, path).toEqual(secure)
      expect(op?.responses[403], path).toBeDefined()
      expect(op?.description, path).toMatch(/no agent token scope reaches WHOOP/)
    }
    const callback = paths['/v1/whoop/callback']?.get
    expect(callback?.security).toEqual([])
    expect(callback?.responses[200]).toMatchObject({ content: { 'text/html': expect.anything() } })
    expect(callback?.responses[502]).toBeUndefined()
    const finish = paths['/v1/whoop/complete']?.post as unknown as {
      requestBody?: { content: Record<string, { schema: unknown }> }
      responses: Record<number, unknown>
    }
    expect(finish.requestBody?.content['application/json']?.schema).toEqual(
      z.toJSONSchema(whoopCompleteBody, { io: 'input' }),
    )
    for (const status of [200, 400, 401, 403, 502, 503])
      expect(finish.responses[status]).toBeDefined()
    expect(paths['/v1/whoop/days']?.get?.responses[502]).toBeDefined()
    expect(paths['/v1/whoop/connect']?.post?.responses[503]).toBeDefined()
  })

  it('documents the exercise stills route as a protected JPEG download', () => {
    const still = openApi(false).paths['/v1/exercise-images/{id}/{frame}']?.get
    expect(still).toMatchObject({
      operationId: 'getExerciseImage',
      security: secure,
      responses: {
        200: { content: { 'image/jpeg': { schema: { type: 'string' } } } },
        401: expect.anything(),
        403: expect.anything(),
        404: expect.anything(),
      },
    })
    expect(still?.parameters?.map((p) => [p.name, p.in, p.required])).toEqual([
      ['id', 'path', true],
      ['frame', 'path', true],
    ])
  })

  it('documents agent tokens, review, sessions and audit as protected operations', () => {
    const doc = openApi(false)
    const op = (path: string, method: 'get' | 'post' | 'delete') => {
      const found = (doc.paths[path] as Record<string, unknown> | undefined)?.[method] as
        | {
            security: unknown
            responses: Record<number, { content?: Record<string, { schema: unknown }> }>
            requestBody?: { content: Record<string, { schema: unknown }> }
            parameters?: { name: string; in: string }[]
          }
        | undefined
      if (!found) throw new Error(`${method} ${path} is not documented`)
      expect(found.security).toEqual(secure)
      for (const status of [401, 403]) expect(found.responses[status]).toBeDefined()
      return found
    }
    const create = op('/v1/tokens', 'post')
    expect(create.requestBody?.content[json]?.schema).toEqual(
      z.toJSONSchema(createTokenBody, { io: 'input' }),
    )
    expect(create.responses[201]?.content?.[json]?.schema).toEqual({
      $ref: '#/components/schemas/CreatedToken',
    })
    expect(doc.components.schemas.CreatedToken).toMatchObject({
      required: expect.arrayContaining(['token', 'expiresAt', 'scopes']),
    })
    expect(op('/v1/tokens', 'get').responses[200]?.content?.[json]?.schema).toMatchObject({
      properties: { tokens: { items: { $ref: '#/components/schemas/Token' } } },
    })
    expect(doc.components.schemas.Token?.properties).not.toHaveProperty('token')
    for (const [path, method] of [
      ['/v1/tokens/{id}', 'delete'],
      ['/v1/sessions/{id}', 'delete'],
      ['/v1/agent-mutations/{id}/revert', 'post'],
    ] as const) {
      expect(op(path, method).parameters).toEqual([
        expect.objectContaining({ name: 'id', in: 'path', required: true }),
      ])
    }
    expect(op('/v1/tokens/{id}', 'delete').responses[204]).toBeDefined()
    expect(op('/v1/sessions', 'get').responses[200]?.content?.[json]?.schema).toMatchObject({
      properties: { sessions: { items: { $ref: '#/components/schemas/DeviceSession' } } },
    })
    expect(op('/v1/agent-mutations', 'get').responses[200]?.content?.[json]?.schema).toMatchObject({
      properties: { mutations: { items: { $ref: '#/components/schemas/AgentMutation' } } },
    })
    const revert = op('/v1/agent-mutations/{id}/revert', 'post')
    expect(revert.responses[409]).toBeDefined()
    expect(revert.responses[200]?.content?.[json]?.schema).toMatchObject({
      required: ['id', 'revertedAt', 'appliedSeq'],
    })
    expect(op('/v1/audit', 'get').responses[200]?.content?.[json]?.schema).toMatchObject({
      properties: { events: { items: { $ref: '#/components/schemas/AuditEvent' } } },
    })
  })
  it('documents the friends routes as protected operations that return only cards', () => {
    const doc = openApi(false)
    const paths = doc.paths as Record<
      string,
      Record<
        string,
        { security: unknown; responses: Record<number, unknown>; parameters?: unknown[] }
      >
    >
    for (const [path, method, ok] of [
      ['/v1/friends/codes', 'post', 201],
      ['/v1/friends/accept', 'post', 200],
      ['/v1/friends/{id}', 'delete', 204],
      ['/v1/friends/cards', 'get', 200],
    ] as const) {
      const op = paths[path]?.[method]
      expect(op?.security, path).toEqual(secure)
      for (const status of [ok, 401, 403])
        expect(op?.responses[status], `${path} ${status}`).toBeDefined()
    }
    expect(paths['/v1/friends/accept']?.post?.responses[429]).toBeDefined()
    expect(paths['/v1/friends/{id}']?.delete?.parameters).toEqual([
      expect.objectContaining({ name: 'id', in: 'path', required: true }),
    ])
    expect(
      (paths['/v1/friends/cards']?.get?.responses[200] as { content?: unknown } | undefined)
        ?.content,
    ).toMatchObject({
      [json]: {
        schema: {
          required: ['friends', 'own'],
          properties: {
            own: {
              $ref: '#/components/schemas/FriendCard',
              description: expect.stringMatching(/request time.*newer than the stored card/s),
            },
          },
        },
      },
    })
    const friend = doc.components.schemas.Friend as { properties: Record<string, unknown> }
    expect(Object.keys(friend.properties).sort()).toEqual(['card', 'displayName', 'id', 'since'])
    expect(JSON.stringify(doc.components.schemas.FriendCard)).not.toMatch(/workoutId|"sets"/)
  })

  it('documents the scopes each mutation needs, including owned settings fields', () => {
    const doc = openApi(false)
    const about = (name: string) =>
      (doc.paths[`/v1/mutations/${name}`] as { post: { description: string } }).post.description
    expect(about('logSet')).toBe('Agent tokens need `workouts:write`.')
    expect(about('deleteSet')).toBe('Agent tokens need `workouts:write` and `workouts:delete`.')
    expect(about('deleteGoal')).toBe(
      'Agent tokens need `body:write` and `body:read` and `body:delete`.',
    )
    expect(about('deletePlanVersion')).toBe(
      'Agent tokens need `body:write` and `body:read` and `body:delete`.',
    )
    expect(about('removeWeighIn')).toBe(
      'Agent tokens need `body:write` and `body:read` and `body:delete`.',
    )
    expect(about('removeMeasurement')).toBe(
      'Agent tokens need `body:write` and `body:read` and `body:delete`.',
    )
    expect(about('setMeasurement')).toBe('Agent tokens need `body:write` and `body:read`.')
    expect(about('updateSettings')).toBe(
      'Agent tokens need `settings:write`. A patch that changes `goalWeight` also needs ' +
        '`body:write` and `body:read`. A patch that changes `noLossTargets` also needs ' +
        '`body:write` and `body:read`. A patch that changes `nutritionTargets` also needs ' +
        '`nutrition:write` and `nutrition:read`. A patch that changes `profile` also needs ' +
        '`body:write` and `body:read`.',
    )
  })

  it('describes the optional reason beside args and returns it in agent review', () => {
    const doc = openApi(false)
    const reason = {
      type: 'string',
      minLength: 1,
      maxLength: MAX_REASON_LENGTH,
      description: expect.stringContaining('The owner sees it'),
    }
    type Schema = z.core.JSONSchema.JSONSchema
    for (const { name } of trainingMutations) {
      const direct = doc.paths[`/v1/mutations/${name}`]?.post?.requestBody?.content[json].schema
      expect(direct?.properties?.reason).toEqual(reason)
      expect(direct?.required).not.toContain('reason')
    }
    const pushed = doc.paths['/v1/sync/push']?.post?.requestBody?.content[json].schema
    const mutations = pushed?.properties?.mutations as { items?: { oneOf?: Schema[] } } | undefined
    const queued = mutations?.items?.oneOf ?? []
    expect(queued).toHaveLength(trainingMutations.length)
    for (const envelope of queued) {
      expect(envelope.properties?.reason).toEqual(reason)
      expect(envelope.required).not.toContain('reason')
    }
    const listed = doc.components.schemas.AgentMutation as z.core.JSONSchema.JSONSchema
    expect(listed.required).toContain('reason')
    expect(listed.properties?.reason).toMatchObject({
      anyOf: [{ type: 'string', maxLength: MAX_REASON_LENGTH }, { type: 'null' }],
    })
  })

  it('names every code a mutation can be refused with', () => {
    const doc = openApi(false)
    const error = doc.components.schemas.Error as { properties: { error: { description: string } } }
    for (const code of Object.values(MUTATION_ERRORS).flat())
      expect(error.properties.error.description).toContain(code)
  })
})
