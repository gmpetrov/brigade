import pg from 'pg'

/**
 * Run `work` while no other test file sweeps uploads: test files run at once on one database, and
 * sweepFileUploads (src/uploads.ts) removes every workspace's uploads that are due, theirs too,
 * each file with a bucket of its own. Held from making an upload due to its last check.
 */
export async function sweepAlone<T>(work: () => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query(`select pg_advisory_lock(hashtext('test:sweep-uploads'))`)
    return await work()
  } finally {
    // Its connection gone, the lock is too.
    await client.end()
  }
}
