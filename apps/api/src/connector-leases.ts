// Leases on one object of a connection (a Google Play app), so two calls never change it at once:
// Play keeps one open edit per app and account, and opening a second loses the first.
import type { ScopedDb } from './db.js'
import { ConnectorError } from './connectors/types.js'

/** Long enough for a 25 MB upload and its commit; a lease a dead call left goes after it. */
export const LEASE_MS = 15 * 60_000

/**
 * Run `work` holding the connection's lease on `key`, or refuse at once when another call holds
 * it. An expired lease is taken over; the unique (connectionId, key) row decides a race.
 */
export function leases(db: ScopedDb, connectionId: string, holder: string) {
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const now = new Date()
    await db.connectorLease.deleteMany({ where: { connectionId, key, until: { lt: now } } })
    try {
      await db.connectorLease.create({
        data: { connectionId, key, holder, until: new Date(now.getTime() + LEASE_MS) },
      } as never)
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002')
        throw new ConnectorError(
          `Another change to ${key.split(':').pop()} from Brigade is in progress on this account: try again in a few minutes`,
          409,
        )
      throw error
    }
    try {
      return await work()
    } finally {
      await db.connectorLease
        .deleteMany({ where: { connectionId, key, holder } })
        .catch(() => undefined)
    }
  }
}
