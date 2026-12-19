import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../server/src/app.ts'
import { createAuth } from '../../server/src/auth.ts'
import { openDatabase } from '../../server/src/db.ts'

const SRC = import.meta.dirname
const MAIN = join(SRC, 'main.ts')

/** Runs main.ts to exit without blocking this process (the test server shares its event loop). */
function runMain(env: Record<string, string>) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((ok, fail) => {
    const child = spawn(process.execPath, [MAIN], { env: { ...getDefaultEnvironment(), ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', fail)
    child.on('close', (status) => ok({ status, stdout, stderr }))
    child.stdin.end()
  })
}

describe('mcp source', () => {
  it('mcp never reads the database file', () => {
    const sources = readdirSync(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    expect(sources).toEqual(expect.arrayContaining(['main.ts', 'reads.ts', 'tools.ts']))
    for (const file of sources) {
      const text = readFileSync(join(SRC, file), 'utf8')
      const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
        (m) => m[1],
      )
      for (const specifier of imports) {
        expect(specifier, file).not.toMatch(/^(node:)?(sqlite|fs|fs\/promises)$/)
        expect(specifier, file).not.toMatch(/^\.{1,2}\/.*server\/|^@mvpgym\/server/)
      }
    }
  })
})

describe('stdio entry point', () => {
  let dir: string
  let db: DatabaseSync
  let server: Server
  let baseUrl: string
  let token: string

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'gym-mcp-stdio-'))
    db = openDatabase(join(dir, 'app.db'))
    server = createApp({ db, version: 'test' })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = createAuth(db)
    const { userId } = await auth.provision({
      login: 'owner',
      displayName: 'Owner',
      password: 'synthetic password for mcp tests',
    })
    const session = auth.issueSession(userId, 'Phone').token
    const res = await fetch(`${baseUrl}/v1/tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'agent', scopes: ['training:read', 'routines:write'] }),
    })
    token = ((await res.json()) as { token: string }).token
  })

  afterAll(async () => {
    await new Promise((ok) => server.close(ok))
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('speaks MCP on stdout and lists the scoped tools', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MAIN],
      env: { ...getDefaultEnvironment(), MVPGYM_URL: baseUrl, MVPGYM_TOKEN: token },
      stderr: 'pipe',
    })
    let stderr = ''
    transport.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    const client = new Client({ name: 'stdio-test', version: '0' })
    await client.connect(transport)
    try {
      const names = (await client.listTools()).tools.map((t) => t.name)
      expect(names).toContain('createRoutine')
      expect(names).not.toContain('logSet')
      const routines = await client.callTool({ name: 'list_routines', arguments: {} })
      expect(routines.isError).toBeFalsy()
    } finally {
      await client.close()
    }
    expect(stderr).not.toContain(token)
  })

  it('exits with a message on stderr when configuration is missing, never echoing the token', async () => {
    const run = await runMain({ MVPGYM_TOKEN: 'gnt_secret-value' })
    expect(run.status).not.toBe(0)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain('MVPGYM_URL')
    expect(run.stderr).not.toContain('gnt_secret-value')
  })

  it('exits on stderr when the server rejects the token', async () => {
    const run = await runMain({ MVPGYM_URL: baseUrl, MVPGYM_TOKEN: 'gnt_revoked' })
    expect(run.status).not.toBe(0)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain('unauthorized')
    expect(run.stderr).not.toContain('gnt_revoked')
  })

  it('still reads the GYM_NEXT_ names with a warning, and prefers the MVPGYM_ ones', async () => {
    const legacy = await runMain({ GYM_NEXT_URL: baseUrl, GYM_NEXT_TOKEN: 'gnt_revoked' })
    expect(legacy.status).not.toBe(0)
    expect(legacy.stderr).toContain('GYM_NEXT_URL is deprecated')
    expect(legacy.stderr).toContain('unauthorized')
    expect(legacy.stderr).not.toContain('gnt_revoked')
    const both = await runMain({
      MVPGYM_URL: baseUrl,
      MVPGYM_TOKEN: 'gnt_revoked',
      GYM_NEXT_URL: 'http://127.0.0.1:9',
      GYM_NEXT_TOKEN: 'gnt_other',
    })
    expect(both.stderr).toContain('unauthorized')
    expect(both.stderr).not.toContain('deprecated')
  })
})
