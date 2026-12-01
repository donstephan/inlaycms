import { z } from 'zod'
import { DEFAULT_RETENTION, defaultRange, granularityFor } from '../../../core/analytics/ranges.js'
import { InlayError } from '../../../core/errors.js'
import { t } from '../../../core/messages/index.js'
import type { AnalyticsPeriod, AnalyticsRetention, Ctx } from '../../../core/types.js'
import type { ToolRegistrar } from '../access.js'
import { READ_ONLY } from '../documents.js'
import { ok, tool } from '../results.js'
import type { McpDeps } from '../server.js'

/** The longest range hourly counts are given for, as on the admin's Analytics screen. */
const HOURLY_MAX_DAYS = 7

/** The page or entry a counted path shows now, or `null` when it is no longer one (or is a route of the site's code). */
async function documentAt(deps: McpDeps, path: string) {
  const lookup = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  const match = await deps.core.resolvePath(lookup, { state: 'published' })
  if (match.kind !== 'page') return null
  const { documentId, groupId, type, locale, title } = match.document
  return { id: documentId, groupId, type, locale, title }
}

/** `get_analytics`. */
export function register(server: ToolRegistrar, deps: McpDeps, _ctx: Ctx): void {
  const retention: AnalyticsRetention = deps.analytics ?? DEFAULT_RETENTION
  const input = z.object({
    days: z.number().int().min(1).max(retention.dailyDays).describe(t('mcp.param.analyticsDays', { max: retention.dailyDays })).optional(),
    granularity: z.enum(['hour', 'day']).describe(t('mcp.param.analyticsGranularity')).optional(),
  })

  server.registerTool(
    'get_analytics',
    {
      title: t('mcp.tool.get_analytics.title'),
      description: t('mcp.tool.get_analytics.description'),
      inputSchema: input,
      annotations: READ_ONLY,
    },
    tool<z.infer<typeof input>, unknown>(async (args) => {
      const days = args.days ?? defaultRange(retention)
      const hourly = granularityFor(days, retention) === 'hour'
      if (args.granularity === 'hour' && !hourly) {
        throw new InlayError('validation', 'mcp.analyticsHourly', { max: Math.min(HOURLY_MAX_DAYS, retention.hourlyDays) })
      }
      const granularity: AnalyticsPeriod = args.granularity ?? (hourly ? 'hour' : 'day')
      const report = await deps.core.analyticsReport({ days, granularity, now: deps.now() })
      const topPages = await Promise.all(
        report.topPages.map(async ({ path, requests }) => ({
          path,
          url: `${deps.baseUrl}${path}`,
          requests,
          document: await documentAt(deps, path),
        })),
      )
      return ok({ days, granularity, since: report.since, totals: report.totals, series: report.series, topPages })
    }, deps.log),
  )
}
