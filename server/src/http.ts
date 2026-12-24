import type { IncomingMessage, ServerResponse } from 'node:http'
import { MIMEType } from 'node:util'

const maxJsonBytes = 256 * 1024

export class HttpError extends Error {
  readonly status: number
  readonly code: string
  /** Extra response fields, such as the scope a 403 is missing. Never secrets. */
  readonly detail: Readonly<Record<string, string>>

  constructor(status: number, code: string, detail: Record<string, string> = {}) {
    super(code)
    this.status = status
    this.code = code
    this.detail = detail
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed) return
  // Finish the response before closing a rejected upload.
  if (status === 413 || (status >= 400 && !res.req.complete)) {
    res.setHeader('connection', 'close')
  }
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

/** For an answer that is already JSON text. */
export function sendJsonBytes(res: ServerResponse, body: Buffer): void {
  if (res.destroyed) return
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length })
  res.end(body)
}

function requireJsonContentType(value: string | undefined): void {
  let mediaType: MIMEType
  try {
    mediaType = new MIMEType(value ?? '')
  } catch {
    throw new HttpError(415, 'unsupported_media_type')
  }
  const charset = mediaType.params.get('charset')
  if (
    mediaType.essence !== 'application/json' ||
    (charset !== null && charset.toLowerCase() !== 'utf-8')
  ) {
    throw new HttpError(415, 'unsupported_media_type')
  }
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  requireJsonContentType(req.headers['content-type'])
  const encoding = req.headers['content-encoding']
  if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') {
    throw new HttpError(415, 'unsupported_content_encoding')
  }
  if (Number(req.headers['content-length']) > maxJsonBytes) {
    throw new HttpError(413, 'payload_too_large')
  }

  let body = Buffer.alloc(0)
  let size = 0
  try {
    // Exiting this iterator must leave the socket available for a 413 response.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const bytes = chunk as Buffer
      const nextSize = size + bytes.length
      if (nextSize > maxJsonBytes) throw new HttpError(413, 'payload_too_large')
      if (nextSize > body.length) {
        // Keep one bounded buffer instead of retaining each socket chunk's backing memory.
        const expanded = Buffer.allocUnsafe(
          Math.min(maxJsonBytes, Math.max(nextSize, body.length * 2)),
        )
        body.copy(expanded, 0, 0, size)
        body = expanded
      }
      bytes.copy(body, size)
      size = nextSize
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, size))
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'invalid_json')
  }
}
