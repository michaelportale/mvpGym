// stdio entry point: MVPGYM_URL=... MVPGYM_TOKEN=... node mcp/src/main.ts
// stdout carries only MCP protocol messages; every diagnostic goes to stderr. The token is never
// written anywhere.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createGymMcp } from './tools.ts'

const log = (line: string) => {
  process.stderr.write(`mvpgym-mcp: ${line}\n`)
}

/** The new name, or the name from before the mvpGym rename so existing client configs keep working. */
function setting(name: 'URL' | 'TOKEN') {
  const current = process.env[`MVPGYM_${name}`]
  if (current) return current
  const legacy = process.env[`GYM_NEXT_${name}`]
  if (legacy) log(`GYM_NEXT_${name} is deprecated: rename it to MVPGYM_${name}`)
  return legacy
}

const baseUrl = setting('URL')
const token = setting('TOKEN')
if (!baseUrl || !token) {
  log('set MVPGYM_URL (the server base URL) and MVPGYM_TOKEN (an agent token)')
  process.exit(2)
}

try {
  const gym = await createGymMcp({ baseUrl, token, log })
  await gym.server.connect(new StdioServerTransport())
  log(`serving ${gym.tools.length} tools for scopes: ${gym.scopes.join(' ')}`)
} catch (error) {
  log(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
