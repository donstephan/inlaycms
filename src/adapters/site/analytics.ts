import type { FastifyInstance, FastifyRequest } from 'fastify'
import { dayKey, hourKey } from '../../core/analytics/buckets.js'
import type { Core } from '../../core/core.js'
import type { AnalyticsBatch, AnalyticsPeriod, AnalyticsRetention } from '../../core/types.js'
import { startBackupSchedule, type BackupSchedule } from './backup-schedule.js'

/** How often the counts held in memory are saved. */
export const ANALYTICS_FLUSH_MS = 60_000

/** The most distinct paths held in memory between two saves. */
export const MAX_PATHS = 1000

/** Failed saves in a row (an hour's worth) after which the unsaved counts are dropped rather than kept in memory. */
export const MAX_FAILED_FLUSHES = 60

const MAX_PATH_LENGTH = 200

/**
 * Paths the current site always answers itself, with everything under them: turning preview on and off, the push
 * API and the other `/_inlay` routes, the admin, logging in, MCP and the `.well-known` URLs. A preview only shows the
 * release's pages, and analytics never counts them.
 */
const LOCAL_PREFIXES = ['/_inlay', '/admin', '/api/auth', '/mcp', '/.well-known']

export function isInlayPath(path: string): boolean {
  return LOCAL_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

const BOT = /bot|crawl|spider|slurp|fetch|monitor|preview|headless|lighthouse|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch/i

export function isBot(userAgent: string | undefined): boolean {
  return userAgent === undefined || userAgent === '' || BOT.test(userAgent)
}

/** `url` up to the first `?` or `#`, cut to 200 characters. */
export function pagePath(url: string): string {
  const end = url.search(/[?#]/)
  return (end === -1 ? url : url.slice(0, end)).slice(0, MAX_PATH_LENGTH)
}

const responseBytes = new WeakMap<FastifyRequest, number>()
const notModifiedFor = new WeakMap<FastifyRequest, { status: number; type: string }>()
const skipped = new WeakSet<FastifyRequest>()

/** The size of a body Fastify can't measure, such as a file stream. */
export function setResponseBytes(request: FastifyRequest, bytes: number): void {
  responseBytes.set(request, bytes)
}

/** The response a 304 for `request` stands in for, so a page the browser already has still counts as a page. */
export function setNotModified(request: FastifyRequest, response: { status: number; type: string }): void {
  notModifiedFor.set(request, response)
}

/** Leaves `request` out of the counts, such as one answered by a release's preview. */
export function skipAnalytics(request: FastifyRequest): void {
  skipped.add(request)
}

/** Requests counted in memory by hour and day, until `take` hands them over. */
export class AnalyticsCounter {
  private traffic = new Map<string, AnalyticsBatch['traffic'][number]>()
  private pages = new Map<string, AnalyticsBatch['pages'][number]>()
  private paths = new Set<string>()

  constructor(private readonly maxPaths = MAX_PATHS) {}

  add(hit: { at: Date; status: number; bytes: number; page: string | null }): void {
    const page = hit.page !== null && (this.paths.has(hit.page) || this.paths.size < this.maxPaths) ? hit.page : null
    for (const [period, bucket] of [['hour', hourKey(hit.at)], ['day', dayKey(hit.at)]] as const) {
      this.addTraffic({ period, bucket, status: hit.status, requests: 1, bytes: hit.bytes })
      if (page !== null) this.addPage({ period, bucket, path: page, requests: 1 })
    }
  }

  take(): AnalyticsBatch {
    const batch = { traffic: [...this.traffic.values()], pages: [...this.pages.values()] }
    this.traffic = new Map()
    this.pages = new Map()
    this.paths = new Set()
    return batch
  }

  /** Adds back a batch that couldn't be saved; pages for paths past the limit are dropped, as in `add`. */
  putBack(batch: AnalyticsBatch): void {
    for (const row of batch.traffic) this.addTraffic(row)
    for (const row of batch.pages) {
      if (this.paths.has(row.path) || this.paths.size < this.maxPaths) this.addPage(row)
    }
  }

  private addTraffic(row: AnalyticsBatch['traffic'][number]): void {
    const key = `${row.period}|${row.bucket}|${row.status}`
    const known = this.traffic.get(key)
    if (known) {
      known.requests += row.requests
      known.bytes += row.bytes
    } else {
      this.traffic.set(key, { ...row })
    }
  }

  private addPage(row: { period: AnalyticsPeriod; bucket: string; path: string; requests: number }): void {
    this.paths.add(row.path)
    const key = `${row.period}|${row.bucket}|${row.path}`
    const known = this.pages.get(key)
    if (known) known.requests += row.requests
    else this.pages.set(key, { ...row })
  }
}

/**
 * Counts the public site's requests in memory and saves them every `ANALYTICS_FLUSH_MS`, from when the app is ready,
 * and once more on `stop`. A save that fails keeps its counts for the next one, until `MAX_FAILED_FLUSHES` in a row
 * have failed: then they are dropped and `onDropped` is called.
 */
export function registerAnalytics(
  app: FastifyInstance,
  opts: { core: Core; now: () => Date; retention: AnalyticsRetention; onError(e: unknown): void; onDropped(): void },
): { stop(): Promise<void> } {
  const counter = new AnalyticsCounter()
  const { core, now, retention } = opts

  app.addHook('onResponse', async (request, reply) => {
    if (skipped.has(request)) return
    const path = request.url.split('?')[0] ?? request.url
    // The matched route as well: Fastify answers `/%61dmin/x` with the `/admin/x` route.
    if (isInlayPath(path) || (request.routeOptions.url !== undefined && isInlayPath(request.routeOptions.url))) return
    const status = reply.statusCode
    const set = responseBytes.get(request)
    let bytes: number
    if (request.method === 'HEAD' || status === 304) bytes = 0
    else if (set !== undefined) bytes = set
    else {
      const length = Number(reply.getHeader('content-length'))
      bytes = Number.isNaN(length) ? 0 : length
    }
    const stoodFor = status === 304 ? notModifiedFor.get(request) : undefined
    const type = stoodFor?.type ?? reply.getHeader('content-type')
    const shownStatus = stoodFor?.status ?? status
    const isPage =
      request.method === 'GET' &&
      shownStatus >= 200 &&
      shownStatus < 300 &&
      typeof type === 'string' &&
      type.startsWith('text/html') &&
      !isBot(request.headers['user-agent'])
    counter.add({ at: now(), status, bytes, page: isPage ? pagePath(request.url) : null })
  })

  let failures = 0
  let lastSaved: Date | undefined
  const flush = async () => {
    const batch = counter.take()
    const at = now()
    try {
      await core.recordAnalytics(batch, { retention, now: at, ...(lastSaved && { lastSaved }) })
      lastSaved = at
      failures = 0
    } catch (e) {
      failures += 1
      if (failures < MAX_FAILED_FLUSHES) counter.putBack(batch)
      else {
        failures = 0
        opts.onDropped()
      }
      throw e
    }
  }

  let schedule: BackupSchedule | undefined
  app.addHook('onReady', async () => {
    schedule = startBackupSchedule(flush, { intervalMs: ANALYTICS_FLUSH_MS, onError: opts.onError })
  })

  return {
    async stop() {
      await schedule?.stop()
      try {
        await flush()
      } catch (e) {
        opts.onError(e)
      }
    },
  }
}
