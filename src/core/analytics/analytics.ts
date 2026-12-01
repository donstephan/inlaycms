import { sql } from 'kysely'
import type { AnalyticsBatch, AnalyticsPeriod, AnalyticsPoint, AnalyticsReport, AnalyticsRetention, CoreDeps } from '../types.js'
import { dayKey, hourKey } from './buckets.js'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** The paths kept per bucket: closed buckets keep their top ones; the current one only once it grows past `open`. */
const TRIM = { closed: { hour: 100, day: 200 }, open: { hour: 1000, day: 2000 } } as const

/**
 * Adds a batch to its buckets (so two flushes into one bucket add up), drops expired buckets, trims closed ones to
 * their top paths, and trims the current ones when they outgrow `TRIM.open`. With `lastSaved` (the previous
 * successful save) only the buckets that closed since then are trimmed, as older ones were trimmed back then and a
 * batch holds nothing older; without it every closed bucket is.
 */
export async function recordAnalytics(
  deps: CoreDeps,
  batch: AnalyticsBatch,
  opts: { retention: AnalyticsRetention; now: Date; lastSaved?: Date },
): Promise<void> {
  const { retention, now, lastSaved } = opts
  const hourCut = hourKey(new Date(now.getTime() - (retention.hourlyDays * 24 - 1) * HOUR))
  const dayCut = dayKey(new Date(now.getTime() - (retention.dailyDays - 1) * DAY))
  const current = { hour: hourKey(now), day: dayKey(now) }
  const closedSince = lastSaved && { hour: hourKey(lastSaved), day: dayKey(lastSaved) }
  await deps.db.transaction().execute(async (trx) => {
    for (const row of batch.traffic) {
      await trx
        .insertInto('analytics_traffic')
        .values(row)
        .onConflict((oc) =>
          oc.columns(['period', 'bucket', 'status']).doUpdateSet({
            requests: sql`requests + excluded.requests`,
            bytes: sql`bytes + excluded.bytes`,
          }),
        )
        .execute()
    }
    for (const row of batch.pages) {
      await trx
        .insertInto('analytics_pages')
        .values(row)
        .onConflict((oc) =>
          oc.columns(['period', 'bucket', 'path']).doUpdateSet({ requests: sql`requests + excluded.requests` }),
        )
        .execute()
    }
    for (const table of ['analytics_traffic', 'analytics_pages'] as const) {
      await trx
        .deleteFrom(table)
        .where((eb) =>
          eb.or([
            eb.and([eb('period', '=', 'hour'), eb('bucket', '<', hourCut)]),
            eb.and([eb('period', '=', 'day'), eb('bucket', '<', dayCut)]),
          ]),
        )
        .execute()
    }
    for (const period of ['hour', 'day'] as const) {
      for (const [open, limit] of [
        [false, TRIM.closed[period]],
        [true, TRIM.open[period]],
      ] as const) {
        const which = open
          ? sql`bucket = ${current[period]}`
          : closedSince
            ? sql`bucket >= ${closedSince[period]} AND bucket < ${current[period]}`
            : sql`bucket < ${current[period]}`
        await sql`
          DELETE FROM analytics_pages WHERE rowid IN (
            SELECT rowid FROM (
              SELECT rowid, row_number() OVER (PARTITION BY bucket ORDER BY requests DESC, path) AS n
              FROM analytics_pages WHERE period = ${period} AND ${which}
            ) WHERE n > ${limit})`.execute(trx)
      }
    }
  })
}

function emptyPoint(bucket: string): AnalyticsPoint {
  return { bucket, ok: 0, redirect: 0, notFound: 0, refused: 0, error: 0, bytes: 0 }
}

/** Traffic over the last `days` days, by hour or by day, zero-filled, with the top pages and the first day counted. */
export async function analyticsReport(
  deps: CoreDeps,
  query: { days: number; granularity: AnalyticsPeriod; now: Date },
): Promise<AnalyticsReport> {
  const { days, granularity, now } = query
  const keyOf = granularity === 'hour' ? hourKey : dayKey
  const step = granularity === 'hour' ? HOUR : DAY
  const count = granularity === 'hour' ? days * 24 : days
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) keys.push(keyOf(new Date(now.getTime() - i * step)))
  const first = keys[0] ?? keyOf(now)
  const last = keys[keys.length - 1] ?? first

  const points = new Map(keys.map((k) => [k, emptyPoint(k)]))
  const totals = { requests: 0, bytes: 0, serverErrors: 0, notFound: 0 }
  const rows = await deps.db
    .selectFrom('analytics_traffic')
    .select(['bucket', 'status', sql<number>`sum(requests)`.as('requests'), sql<number>`sum(bytes)`.as('bytes')])
    .where('period', '=', granularity)
    .where('bucket', '>=', first)
    .where('bucket', '<=', last)
    .groupBy(['bucket', 'status'])
    .execute()
  for (const row of rows) {
    const point = points.get(row.bucket)
    if (!point) continue
    const requests = Number(row.requests)
    const bytes = Number(row.bytes)
    if (row.status < 300 || row.status === 304) point.ok += requests
    else if (row.status < 400) point.redirect += requests
    else if (row.status === 404) point.notFound += requests
    else if (row.status < 500) point.refused += requests
    else point.error += requests
    point.bytes += bytes
    totals.requests += requests
    totals.bytes += bytes
    if (row.status >= 500) totals.serverErrors += requests
    if (row.status === 404) totals.notFound += requests
  }

  const pages = await deps.db
    .selectFrom('analytics_pages')
    .select(['path', sql<number>`sum(requests)`.as('requests')])
    .where('period', '=', granularity)
    .where('bucket', '>=', first)
    .where('bucket', '<=', last)
    .groupBy('path')
    .orderBy('requests', 'desc')
    .orderBy('path')
    .limit(20)
    .execute()

  const since = await deps.db
    .selectFrom('analytics_traffic')
    .select(sql<string | null>`min(bucket)`.as('since'))
    .where('period', '=', 'day')
    .executeTakeFirst()

  return {
    totals,
    series: keys.map((k) => points.get(k) ?? emptyPoint(k)),
    topPages: pages.map((p) => ({ path: p.path, requests: Number(p.requests) })),
    since: since?.since ?? null,
  }
}
