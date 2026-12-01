import { once } from 'node:events'
import { Agent, type ClientRequest, createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HttpError, readJson, sendJson } from './http.ts'

const jsonHeaders = { 'content-type': 'application/json' }
const limit = 256 * 1024

function responseFor(req: ClientRequest) {
  return new Promise<{ status: number | undefined; body: string; connection?: string }>(
    (resolve, reject) => {
      req.once('error', reject)
      req.once('response', (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          body += chunk
        })
        res.once('error', reject)
        res.once('end', () =>
          resolve({ status: res.statusCode, body, connection: res.headers.connection }),
        )
      })
      req.setTimeout(1000, () => req.destroy(new Error('HTTP response timed out')))
    },
  )
}

describe('HTTP JSON transport', () => {
  let server: Server
  let url: string
  let agent: Agent
  let readFinished: ReturnType<typeof Promise.withResolvers<unknown>>

  beforeEach(async () => {
    readFinished = Promise.withResolvers<unknown>()
    server = createServer(async (req, res) => {
      try {
        sendJson(res, 200, await readJson(req))
        readFinished.resolve(undefined)
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.code })
        } else {
          res.statusCode = 500
          res.end(String(error))
        }
        readFinished.resolve(error)
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    agent = new Agent({ keepAlive: true, maxSockets: 1 })
  })

  afterEach(async () => {
    agent.destroy()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  })

  it('parses UTF-8 JSON when a UTF-8 charset is declared', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'Application/JSON; Charset="UTF-8"' },
      body: '{"name":"Épaulé 💪"}',
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.json()).toEqual({ name: 'Épaulé 💪' })
  })

  it.each([
    ['empty', ''],
    ['malformed', '{'],
    ['invalid UTF-8', Uint8Array.of(0x22, 0xc3, 0x28, 0x22)],
  ] as const)('rejects %s JSON with 400', async (_name, body) => {
    const res = await fetch(url, { method: 'POST', headers: jsonHeaders, body })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_json' })
  })

  it.each([
    ['text/plain', undefined, 'unsupported_media_type'],
    ['application/json; charset=iso-8859-1', undefined, 'unsupported_media_type'],
    ['application/json', 'gzip', 'unsupported_content_encoding'],
  ] as const)('rejects content type %s with encoding %s with 415', async (type, encoding, code) => {
    const headers = new Headers({ 'content-type': type })
    if (encoding) headers.set('content-encoding', encoding)
    const res = await fetch(url, { method: 'POST', headers, body: '{}' })
    expect(res.status).toBe(415)
    expect(await res.json()).toEqual({ error: code })
  })

  it('accepts a JSON body of exactly 256 KiB', async () => {
    const body = `"${'é'.repeat((limit - 2) / 2)}"`
    const res = await fetch(url, { method: 'POST', headers: jsonHeaders, body })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(body)
  })

  it('returns 413 from Content-Length before the client sends any body', async () => {
    const req = request(url, {
      method: 'POST',
      agent,
      headers: { ...jsonHeaders, 'content-length': limit + 1 },
    })
    const response = responseFor(req)
    req.flushHeaders()
    expect(await response).toEqual({
      status: 413,
      body: '{"error":"payload_too_large"}',
      connection: 'close',
    })
  })

  it('returns 413 when chunked input crosses the limit before the client ends it', async () => {
    const req = request(url, { method: 'POST', agent, headers: jsonHeaders })
    const response = responseFor(req)
    req.write(Buffer.alloc(limit / 2, ' '))
    req.write(Buffer.alloc(limit / 2, ' '))
    req.write(' ')
    expect(await response).toEqual({
      status: 413,
      body: '{"error":"payload_too_large"}',
      connection: 'close',
    })
  })

  it('reuses the connection after fully reading malformed JSON', async () => {
    const options = { method: 'POST', agent, headers: jsonHeaders }
    const bad = request(url, options)
    const badResponse = responseFor(bad)
    bad.end('{')
    expect(await badResponse).toMatchObject({ status: 400, connection: 'keep-alive' })

    const good = request(url, options)
    const goodResponse = responseFor(good)
    good.end('{}')
    expect(await goodResponse).toMatchObject({ status: 200, body: '{}' })
    expect(good.reusedSocket).toBe(true)
  })

  it('settles an interrupted upload and continues handling requests', async () => {
    const accepting = once(server, 'request')
    const req = request(url, { method: 'POST', agent, headers: jsonHeaders })
    const closed = new Promise<void>((resolve) => {
      req.once('error', () => resolve())
    })
    req.write('{')
    await accepting
    req.destroy()
    await closed
    expect(await readFinished.promise).toMatchObject({ status: 400, code: 'invalid_json' })

    const res = await fetch(url, { method: 'POST', headers: jsonHeaders, body: '{}' })
    expect(res.status).toBe(200)
  })
})
