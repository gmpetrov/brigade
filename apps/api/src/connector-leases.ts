// Leases on one object at a provider (a Google Play app), so two calls never change it at once:
// Play keeps one open edit per app and account, and opening a second loses the first.
import { prisma, type Scope } from './db.js'
import { ConnectorError } from './connectors/types.js'

/** How long a lease outlives the last sign of its call: a dead call's lease goes after it. */
export const LEASE_MS = 5 * 60_000
/** How often a running call moves its lease on, well within LEASE_MS. */
export const RENEW_MS = 60_000

type LeaseRows = Pick<typeof prisma, 'connectorLease'>

/**
 * Run `work` holding the lease on `key`, or refuse at once when another call holds it. The key is
 * the provider's object (google_play:<package>), not the connection: two connections of the same
 * Google login, in two workspaces, share it. The lease is moved on while `work` runs, so a long
 * upload keeps it; only a lease no call renews expires and is taken over. The unique key decides a
 * race. Unscoped: a lease from another workspace must be seen, and taken over once expired.
 */
export function leases(
  scope: Pick<Scope, 'organizationId' | 'workspaceId'>,
  connectionId: string,
  holder: string,
  db: LeaseRows = prisma,
  clock: { now: () => number; every: (ms: number, f: () => void) => () => void } = {
    now: Date.now,
    every: (ms, f) => {
      const timer = setInterval(f, ms)
      return () => clearInterval(timer)
    },
  },
) {
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const until = () => new Date(clock.now() + LEASE_MS)
    await db.connectorLease.deleteMany({ where: { key, until: { lt: new Date(clock.now()) } } })
    try {
      await db.connectorLease.create({
        data: { ...scope, connectionId, key, holder, until: until() },
      })
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002')
        throw new ConnectorError(
          `Another change to ${key.split(':').pop()} from Brigade is in progress: try again in a few minutes`,
          409,
        )
      throw error
    }
    const stop = clock.every(RENEW_MS, () => {
      void db.connectorLease
        .updateMany({ where: { key, holder }, data: { until: until() } })
        .catch(() => undefined)
    })
    try {
      return await work()
    } finally {
      stop()
      await db.connectorLease.deleteMany({ where: { key, holder } }).catch(() => undefined)
    }
  }
}
