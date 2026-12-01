import { createMcpHandler, McpServer, type AuthInfo, type McpHttpHandler } from '@modelcontextprotocol/server'
import { isAccessLevel, type AccessLevel } from '../../core/auth/access.js'
import type { Core } from '../../core/core.js'
import { InlayError } from '../../core/errors.js'
import { t } from '../../core/messages/index.js'
import type { Actor, AnalyticsRetention, Ctx } from '../../core/types.js'
import { inlayVersion } from '../../core/version.js'
import { limitTools, type ToolRegistrar } from './access.js'
import { createNonceStore, requestStateCodec, type NonceStore } from './request-state.js'
import type { ErrorLog } from './results.js'
import * as analytics from './tools/analytics.js'
import * as history from './tools/history.js'
import * as media from './tools/media.js'
import * as publish from './tools/publish.js'
import * as read from './tools/read.js'
import * as redirects from './tools/redirects.js'
import * as write from './tools/write.js'

/** Downloads a file for `upload_media_from_url`, refusing anything over `maxBytes`. */
export type FetchFile = (url: string, opts: { maxBytes: number }) => Promise<{ data: Uint8Array; filename: string }>

export interface McpDeps {
  core: Core
  /** The site's origin, such as `https://example.com`. */
  baseUrl: string
  /** Signs preview links and request state. */
  secret: string
  now: () => Date
  fetchFile: FetchFile
  uploads: { maxBytes: number }
  /** Where unexpected tool failures are reported. */
  log: ErrorLog
  /** The request-state nonces already acted on, so a publish confirmation can't be replayed. */
  confirmations: NonceStore
  /** The stored release this site runs; `null` or absent when it isn't one (such as under `inlaycms dev`). */
  release?: { id: string; name: string } | null
  /** How long analytics counts are kept, which bounds the range `get_analytics` takes; the defaults when absent. */
  analytics?: AnalyticsRetention
}

/** What `createInlayMcpHandler` needs; it makes its own nonce store when none is given. */
export type McpHandlerOptions = Omit<McpDeps, 'confirmations'> & Partial<Pick<McpDeps, 'confirmations'>>

/** What each tool module exports: registers its tools on `server`, acting as `ctx.actor`. */
export type RegisterTools = (server: ToolRegistrar, deps: McpDeps, ctx: Ctx) => void

const TOOLS: RegisterTools[] = [
  read.register,
  write.register,
  history.register,
  publish.register,
  media.register,
  redirects.register,
  analytics.register,
]

function instructions(deps: McpDeps, access: AccessLevel): string {
  const { guide } = deps.core.registry.site
  const parts = [t('mcp.instructions')]
  if (access === 'drafts') parts.push(t('mcp.instructions.drafts'))
  if (access === 'read') parts.push(t('mcp.instructions.read'))
  if (guide !== undefined && guide.trim() !== '') parts.push(`${t('mcp.siteGuide')}\n${guide}`)
  return parts.join('\n\n')
}

/** Who is calling and what they may do. */
export interface McpCaller {
  actor: Actor
  access: AccessLevel
  via?: string
}

/** The MCP server for one request, with the tools `caller.access` allows, acting as `caller.actor`. */
export function buildServer(deps: McpDeps, caller: McpCaller): McpServer {
  const { verify } = requestStateCodec(deps.secret)
  const server = new McpServer(
    { name: 'inlay', version: inlayVersion() },
    { instructions: instructions(deps, caller.access), requestState: { verify } },
  )
  const ctx: Ctx = { actor: caller.actor, source: 'mcp', ...(caller.via !== undefined && { via: caller.via }) }
  const registrar = limitTools(server, caller.access)
  for (const register of TOOLS) register(registrar, deps, ctx)
  return server
}

function isActor(value: unknown): value is Actor {
  if (typeof value !== 'object' || value === null) return false
  const { id, name, role } = value as Record<string, unknown>
  return (id === null || typeof id === 'string') && typeof name === 'string' && (role === 'owner' || role === 'editor')
}

/** Who `/mcp` authenticated, from `authInfo.extra`. A missing or invalid level counts as read-only. */
function callerOf(authInfo: AuthInfo | undefined): McpCaller {
  const { actor, access, via } = authInfo?.extra ?? {}
  if (!isActor(actor)) throw new InlayError('forbidden', 'error.forbidden')
  return {
    actor,
    access: isAccessLevel(access) ? access : 'read',
    ...(typeof via === 'string' && via !== '' && { via }),
  }
}

/**
 * The stateless `/mcp` handler: a fresh server per request, serving 2026-era clients and, without sessions,
 * 2025-era ones. Authentication happens before it; `authInfo.extra.actor` says who is calling.
 */
export function createInlayMcpHandler(opts: McpHandlerOptions): McpHttpHandler {
  const deps: McpDeps = { ...opts, confirmations: opts.confirmations ?? createNonceStore() }
  return createMcpHandler(({ authInfo }) => buildServer(deps, callerOf(authInfo)), { legacy: 'stateless' })
}
