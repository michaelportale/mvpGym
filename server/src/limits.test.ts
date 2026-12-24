import type { Server } from 'node:http'
import { type AddressInfo, connect, type Socket } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, MAX_OPEN_REQUESTS } from './app.ts'
import { openDatabase } from './db.ts'
import { openApi } from './openapi.ts'

const db = openDatabase(':memory:')
let server: Server
let port: number
const sockets: Socket[] = []

beforeEach(async () => {
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  port = (server.address() as AddressInfo).port
})
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy()
  await new Promise((ok) => server.close(ok))
})

/** A sign-in whose body never finishes, from the visitor the proxy names. */
function stall(visitor: string): Promise<Socket> {
  return new Promise((ok) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(
        `POST /v1/auth/login HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: ${visitor}\r\n` +
          'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
      )
      ok(socket)
    })
    socket.on('error', () => {})
    sockets.push(socket)
  })
}
const health = (visitor: string) =>
  fetch(`http://127.0.0.1:${port}/health`, { headers: { 'x-forwarded-for': visitor } })

it('a visitor holding many requests open is refused more, and nobody else is', async () => {
  await Promise.all(Array.from({ length: MAX_OPEN_REQUESTS }, () => stall('203.0.113.7')))
  await vi.waitFor(async () => {
    const refused = await health('203.0.113.7')
    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ error: 'too_many_requests' })
  })
  expect((await health('198.51.100.4')).status).toBe(200)
  // Letting go gives the places back.
  for (const socket of sockets) socket.destroy()
  await vi.waitFor(async () => expect((await health('203.0.113.7')).status).toBe(200))
})

it('answers every published operation with the documented 429 while a visitor is over it', async () => {
  await Promise.all(Array.from({ length: MAX_OPEN_REQUESTS }, () => stall('203.0.113.7')))
  await vi.waitFor(async () => expect((await health('203.0.113.7')).status).toBe(429))
  const operations = Object.entries(openApi(true).paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path })),
  )
  expect(operations.length).toBeGreaterThan(70)
  for (const { method, path } of operations) {
    const res = await fetch(`http://127.0.0.1:${port}${path.replace(/\{[^}]+\}/g, 'x')}`, {
      method,
      headers: { 'x-forwarded-for': '203.0.113.7' },
    })
    expect(res.status, `${method} ${path}`).toBe(429)
    expect(res.headers.get('content-type'), path).toMatch(/^application\/json/)
    expect(await res.json()).toEqual({ error: 'too_many_requests' })
  }
})

it('cuts off clients that send or read too slowly, and caps connections', () => {
  expect(server.maxConnections).toBeGreaterThan(MAX_OPEN_REQUESTS)
  expect(server.maxConnections).toBeLessThanOrEqual(2048)
  expect(server.headersTimeout).toBeLessThanOrEqual(server.requestTimeout)
  expect(server.requestTimeout).toBeLessThanOrEqual(30_000)
  expect(server.timeout).toBeGreaterThan(0)
})

it('answers a target that is not a URL with 400, not a logged 500', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const answer = await new Promise<string>((ok) => {
    const socket = connect(port, '127.0.0.1', () =>
      socket.write('GET /\\[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'),
    )
    sockets.push(socket)
    socket.once('data', (data) => ok(String(data)))
  })
  expect(answer).toMatch(/^HTTP\/1\.1 400 /)
  expect(logged).not.toHaveBeenCalled()
  logged.mockRestore()
})
