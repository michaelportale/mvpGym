import { useEffect, useState } from 'react'
import type { EngineHost, SyncStatus } from './engine-host.ts'

/** The host's status, refreshed on every host notification. */
export function useSyncStatus(host: EngineHost): SyncStatus {
  const [status, setStatus] = useState(() => host.status())
  useEffect(() => {
    setStatus(host.status())
    return host.subscribe(() => setStatus(host.status()))
  }, [host])
  return status
}
