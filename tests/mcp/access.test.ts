import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { limitTools, TOOL_ACCESS } from '../../src/adapters/mcp/access.js'
import { createInlayMcpHandler } from '../../src/adapters/mcp/server.js'
import type { AccessLevel } from '../../src/core/auth/access.js'
import type { Core } from '../../src/core/core.js'
import { t } from '../../src/core/messages/index.js'
import type { Ctx } from '../../src/core/types.js'
import { makeCore } from '../helpers/core.js'
import { mcpClient, type McpTestClient } from '../helpers/mcp.js'

let core: Core
let owner: Ctx
let editor: Ctx
const open: McpTestClient[] = []

beforeEach(async () => {
  ;({ core, owner, editor } = await makeCore())
  await core.applyShippedContent()
})

afterEach(async () => {
  for (const mcp of open.splice(0)) await mcp.close()
})

async function connect(access: AccessLevel, via?: string) {
  const mcp = await mcpClient({ core, actor: editor.actor, access, ...(via !== undefined && { via }) })
  open.push(mcp)
  return mcp
}

async function toolNames(mcp: McpTestClient) {
  return (await mcp.client.listTools()).tools.map((tool) => tool.name).sort()
}

const names = (level: AccessLevel[]) =>
  Object.entries(TOOL_ACCESS)
    .filter(([, needed]) => level.includes(needed))
    .map(([name]) => name)
    .sort()

describe('tool access levels', () => {
  it('classifies every tool', async () => {
    const tools = await toolNames(await connect('full'))
    expect(tools).toEqual(Object.keys(TOOL_ACCESS).sort())
    expect(tools).toHaveLength(26)
  })

  it('shows a read-only caller the 13 read tools', async () => {
    const tools = await toolNames(await connect('read'))
    expect(tools).toEqual(
      [
        'describe_site', 'describe_type', 'get_document', 'search_entries', 'find_text', 'list_gaps',
        'list_revisions', 'diff_revisions', 'list_media', 'list_redirects', 'list_pending_changes', 'get_preview_link',
        'get_analytics',
      ].sort(),
    )
    expect(tools).toEqual(names(['read']))
  })

  it('shows a drafts caller the 19 read and draft tools', async () => {
    const tools = await toolNames(await connect('drafts'))
    expect(tools).toHaveLength(19)
    expect(tools).toEqual(names(['read', 'drafts']))
    for (const hidden of ['publish', 'unpublish', 'delete_entry', 'delete_media', 'set_media_alt', 'create_redirect', 'delete_redirect']) {
      expect(tools).not.toContain(hidden)
    }
    for (const shown of ['update_document', 'create_entry', 'create_translation', 'restore_revision', 'upload_media_from_url', 'request_media_upload']) {
      expect(tools).toContain(shown)
    }
  })

  it('refuses a hidden tool called by name', async () => {
    const mcp = await connect('drafts')
    const sam = await core.createEntry('testimonials', { fields: { author: 'Sam', quote: 'Lovely' } }, owner)
    let failed = false
    try {
      failed = (await mcp.call('delete_entry', { id: sam.id })).isError
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
    expect((await core.getDocument(sam.id))!.deletedAt).toBeNull()

    // The same call is a good one: at full it deletes, so the refusal above is the level's.
    const deleted = await (await connect('full')).call('delete_entry', { id: sam.id })
    expect(deleted.isError, deleted.text).toBe(false)
    expect((await core.getDocument(sam.id))!.deletedAt).not.toBeNull()
  })

  it('throws for a tool nobody classified', () => {
    const server = new McpServer({ name: 'x', version: '1' })
    expect(() =>
      limitTools(server, 'full').registerTool('made_up', { inputSchema: z.object({}) }, async () => ({ content: [] })),
    ).toThrow()
    expect(() =>
      limitTools(server, 'read').registerTool('made_up', { inputSchema: z.object({}) }, async () => ({ content: [] })),
    ).toThrow()
  })

  it('treats a caller without a level as read-only', async () => {
    const mcp = await connect('full')
    const handler = createInlayMcpHandler(mcp.deps)
    const authInfo = { token: 't', clientId: 'c', scopes: [], extra: { actor: editor.actor } }
    const response = await handler.fetch(
      new Request('https://example.com/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
      { authInfo },
    )
    const data = (await response.text()).split('\n').find((line) => line.startsWith('data: '))!
    const listed = (JSON.parse(data.slice(6)).result.tools as { name: string }[]).map((tool) => tool.name)
    expect(listed).toContain('describe_site')
    expect(listed).not.toContain('update_document')
    await handler.close()
  })

  it('tells a limited assistant what it cannot do', async () => {
    const drafts = (await connect('drafts')).client.getInstructions() ?? ''
    expect(drafts).toContain(t('mcp.instructions.drafts'))
    expect(drafts).not.toContain(t('mcp.instructions.read'))
    const read = (await connect('read')).client.getInstructions() ?? ''
    expect(read).toContain(t('mcp.instructions.read'))
    expect(read).not.toContain(t('mcp.instructions.drafts'))
    const full = (await connect('full')).client.getInstructions() ?? ''
    expect(full).not.toContain(t('mcp.instructions.drafts'))
    expect(full).not.toContain(t('mcp.instructions.read'))
  })

  it('records which assistant saved a draft', async () => {
    const mcp = await connect('drafts', 'Claude')
    const doc = (await core.findSingleton('home'))!
    const saved = await mcp.call('update_document', {
      id: doc.id,
      baseRevisionId: doc.headRev,
      changes: [{ path: 'slots.hero.data.headline', value: 'Hello' }],
    })
    expect(saved.isError, saved.text).toBe(false)
    const { json } = await mcp.call('list_revisions', { id: doc.id })
    expect(json.revisions[0].via).toBe('Claude')
  })
})
