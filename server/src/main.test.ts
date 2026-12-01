import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('defaults the standalone API to loopback and reports the assigned ephemeral port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gym-entry-'))
  const env = { ...process.env, PORT: '0', DATABASE_PATH: join(dir, 'app.db') }
  const {
    HOST: _host,
    PASSKEY_RP_ID: _rp,
    PASSKEY_ORIGIN: _origin,
    ...privateEnv
  } = env as NodeJS.ProcessEnv
  const server = spawn(process.execPath, [fileURLToPath(new URL('./main.ts', import.meta.url))], {
    env: privateEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(server, 'exit')
  try {
    const line = await Promise.race([
      once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) }).then(([data]) =>
        String(data),
      ),
      exited.then(() => {
        throw new Error('Server exited before listening')
      }),
    ])
    const binding = /127\.0\.0\.1:(\d+)/.exec(line)
    expect(binding).toBeTruthy()
    const response = await fetch(`http://127.0.0.1:${binding?.[1]}/health`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ db: 'ok' })
  } finally {
    server.kill()
    await exited
    rmSync(dir, { recursive: true, force: true })
  }
}, 20000)
