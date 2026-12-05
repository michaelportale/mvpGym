// stdio entry point: GYM_NEXT_URL=... GYM_NEXT_TOKEN=... node mcp/src/main.ts
// stdout carries only MCP protocol messages; every diagnostic goes to stderr. The token is never
// written anywhere.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createGymMcp } from './tools.ts'

const log = (line: string) => {
  process.stderr.write(`gym-next-mcp: ${line}\n`)
}

const baseUrl = process.env.GYM_NEXT_URL
const token = process.env.GYM_NEXT_TOKEN
if (!baseUrl || !token) {
  log('set GYM_NEXT_URL (the server base URL) and GYM_NEXT_TOKEN (an agent token)')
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
