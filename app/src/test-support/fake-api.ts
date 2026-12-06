// Tests only: an in-memory Api answering by "METHOD /path".
import type { Api, ApiResult } from '../api/api-client.ts'

export interface FakeApi extends Api {
  calls: { method: string; path: string; body: unknown }[]
}

export function fakeApi(
  routes: Record<string, ApiResult | ((body: unknown) => ApiResult)>,
): FakeApi {
  const calls: FakeApi['calls'] = []
  const answer = async (method: string, path: string, body?: unknown): Promise<ApiResult> => {
    calls.push({ method, path, body })
    const route = routes[`${method} ${path}`]
    if (route === undefined) return { kind: 'refused', status: 404, code: 'not_found' }
    return typeof route === 'function' ? route(body) : route
  }
  return {
    calls,
    get: (path) => answer('GET', path),
    post: (path, body) => answer('POST', path, body),
    del: (path) => answer('DELETE', path),
  }
}
