import type { McpServer, StandardSchemaWithJSON, ToolAnnotations, ToolCallback } from '@modelcontextprotocol/server'
import { allows, type AccessLevel } from '../../core/auth/access.js'
import { InlayError } from '../../core/errors.js'

/** The least access each tool needs. A tool missing here can't be registered. */
export const TOOL_ACCESS: Readonly<Record<string, AccessLevel>> = {
  describe_site: 'read',
  describe_type: 'read',
  get_document: 'read',
  search_entries: 'read',
  find_text: 'read',
  list_gaps: 'read',
  list_revisions: 'read',
  diff_revisions: 'read',
  list_media: 'read',
  list_redirects: 'read',
  list_pending_changes: 'read',
  get_preview_link: 'read',
  get_analytics: 'read',
  update_document: 'drafts',
  create_entry: 'drafts',
  create_translation: 'drafts',
  restore_revision: 'drafts',
  upload_media_from_url: 'drafts',
  request_media_upload: 'drafts',
  publish: 'full',
  unpublish: 'full',
  delete_entry: 'full',
  delete_media: 'full',
  set_media_alt: 'full',
  create_redirect: 'full',
  delete_redirect: 'full',
}

/**
 * What the tool modules register their tools through: `McpServer.registerTool`'s main form, returning nothing,
 * since a tool the caller's level doesn't allow is never registered.
 */
export interface ToolRegistrar {
  registerTool<OutputArgs extends StandardSchemaWithJSON, InputArgs extends StandardSchemaWithJSON | undefined = undefined>(
    name: string,
    config: {
      title?: string
      description?: string
      inputSchema?: InputArgs
      outputSchema?: OutputArgs
      annotations?: ToolAnnotations
    },
    cb: ToolCallback<InputArgs>,
  ): void
}

/** A registrar that skips tools `access` doesn't allow and throws for a tool missing from `TOOL_ACCESS`. */
export function limitTools(server: McpServer, access: AccessLevel): ToolRegistrar {
  return {
    registerTool(name, config, cb) {
      const needed = Object.hasOwn(TOOL_ACCESS, name) ? TOOL_ACCESS[name] : undefined
      if (needed === undefined) throw new InlayError('invalid_operation', 'mcp.toolUnclassified', { name })
      if (allows(access, needed)) server.registerTool(name, config, cb)
    },
  }
}
