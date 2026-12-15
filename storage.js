import pg from 'pg'
import { mkdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

// One process referees a table. A session advisory lock excludes a second writer.
export async function database(url, dir = '.db') {
  let db, close
  let lost = false
  if (url) {
    db = new pg.Client({
      connectionString: url,
      connectionTimeoutMillis: 5000,
      statement_timeout: 8000,
    })
    db.on('error', () => {
      lost = true
    })
    await db.connect()
    close = () => db.end()
    if (!(await db.query('SELECT pg_try_advisory_lock(108204, 1) AS locked')).rows[0].locked) {
      await close()
      throw Error('Database already has an active referee')
    }
  } else {
    if (dir !== 'memory://') await mkdir(dir, { recursive: true, mode: 0o700 })
    db = new PGlite(dir)
    close = () => db.close()
  }
  const tables = ['players', 'sessions', 'matches']
  const restored = {},
    previous = {}
  try {
    for (const name of tables) {
      await db.query(
        'CREATE TABLE IF NOT EXISTS cc_' + name + ' (id text PRIMARY KEY, body jsonb NOT NULL)',
      )
      const where =
        name === 'matches'
          ? " WHERE (body->>'finished') IS NULL OR (body->>'finished')::bigint > $1"
          : ''
      const { rows } = await db.query(
        'SELECT id,body FROM cc_' + name + where,
        where ? [Date.now() - 3600000] : [],
      )
      restored[name] = rows.map(({ id, body }) => [id, body])
      previous[name] = new Map(rows.map(({ id, body }) => [id, JSON.stringify(body)]))
    }
  } catch (e) {
    await close()
    throw e
  }
  async function save(snapshot) {
    if (lost) throw Error('Lost referee lock')
    const next = {}
    await db.query('BEGIN')
    try {
      for (const name of tables) {
        next[name] = new Map()
        const delta = []
        for (const [id, body] of snapshot[name]) {
          const json = JSON.stringify(body)
          next[name].set(id, json)
          if (previous[name].get(id) !== json) delta.push({ id, body })
        }
        if (delta.length)
          await db.query(
            'INSERT INTO cc_' +
              name +
              ' (id,body) SELECT id,body FROM jsonb_to_recordset($1::jsonb) AS incoming(id text,body jsonb) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
            [JSON.stringify(delta)],
          )
        if (name === 'sessions') {
          const expired = [...previous.sessions.keys()].filter((k) => !next.sessions.has(k))
          if (expired.length)
            await db.query('DELETE FROM cc_sessions WHERE id=ANY($1::text[])', [expired])
        }
      }
      await db.query('COMMIT')
      Object.assign(previous, next)
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {})
      throw e
    }
  }
  async function archive(id) {
    const data = await db.query("SELECT body FROM cc_matches WHERE id=$1 AND body ? 'finished'", [id])
    return data.rows[0]?.body
  }
  return { save, restored, archive, close, healthy: () => !lost }
}
