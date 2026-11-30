import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tar from 'tar'
import type { Activity, Ctx } from '../../src/core/types.js'
import { webSite } from '../fixtures/web.js'
import { makeCore } from '../helpers/core.js'

const edits = (list: Activity[]) => list.filter((a): a is Extract<Activity, { kind: 'edit' }> => a.kind === 'edit')

async function setup() {
  const w = await makeCore({ site: webSite })
  await w.core.applyShippedContent()
  const home = (await w.core.findSingleton('home'))!
  const rename = async (title: string, ctx: Ctx) => {
    const current = (await w.core.getDocument(home.id))!
    return w.core.patchDraft(home.id, { baseRevisionId: current.headRev, ops: [{ path: ['fields', 'title'], value: title }] }, ctx)
  }
  return { ...w, home, rename }
}

describe('via', () => {
  it('records via on a revision and reads it back', async () => {
    const w = await setup()
    await w.rename('One', { ...w.owner, source: 'mcp', via: 'Claude' })
    const view = (await w.core.getDocument(w.home.id))!
    expect(view.revision.via).toBe('Claude')
    expect((await w.core.listRevisions(w.home.id))[0]!.via).toBe('Claude')
  })

  it('leaves via null when the context has none', async () => {
    const w = await setup()
    await w.rename('One', w.owner)
    expect((await w.core.getDocument(w.home.id))!.revision.via).toBeNull()
  })

  it('records via on a publish event and shows it in activity', async () => {
    const w = await setup()
    await w.rename('One', w.owner)
    await w.core.publish([w.home.id], { ...w.owner, source: 'mcp', via: 'Claude' })
    const item = (await w.core.recentActivity()).find((a) => a.kind === 'publish')
    expect(item?.via).toBe('Claude')
    const row = await w.db.selectFrom('publish_events').select('via').orderBy('id', 'desc').executeTakeFirstOrThrow()
    expect(row.via).toBe('Claude')
  })

  it('keeps edits by different assistants apart in activity', async () => {
    const w = await setup()
    await w.rename('One', { ...w.owner, source: 'mcp', via: 'Claude' })
    await w.rename('Two', { ...w.owner, source: 'mcp', via: 'Other' })
    const items = edits(await w.core.recentActivity()).filter((i) => i.document.id === w.home.id && i.via !== null)
    expect(items).toHaveLength(2)
    expect(items.map((i) => [i.via, i.count])).toEqual([['Other', 1], ['Claude', 1]])
  })

  it('carries via through export and import, and imports an export without it', async () => {
    const w = await setup()
    await w.rename('One', { ...w.owner, source: 'mcp', via: 'Claude' })
    await w.core.publish([w.home.id], { ...w.owner, source: 'mcp', via: 'Claude' })
    const dir = await mkdtemp(join(tmpdir(), 'inlay-via-'))
    const file = join(dir, 'export.tar.gz')
    await w.core.exportContent(file, w.owner)

    const a = await makeCore({ site: webSite, backups: true })
    await a.core.importContent(file, a.owner)
    const revs = await a.db.selectFrom('revisions').select('via').where('via', 'is not', null).execute()
    expect(revs.length).toBeGreaterThan(0)
    expect((await a.db.selectFrom('publish_events').select('via').execute()).map((r) => r.via)).toContain('Claude')

    const unpacked = await mkdtemp(join(tmpdir(), 'inlay-via-'))
    await tar.x({ file, cwd: unpacked })
    const path = join(unpacked, 'content.ndjson')
    const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean).map((l) => {
      const r = JSON.parse(l)
      delete r.via
      return JSON.stringify(r)
    })
    await writeFile(path, lines.join('\n') + '\n')
    const stripped = join(dir, 'stripped.tar.gz')
    await tar.c({ gzip: true, file: stripped, cwd: unpacked }, await readdir(unpacked))

    const b = await makeCore({ site: webSite, backups: true })
    await b.core.importContent(stripped, b.owner)
    expect((await b.db.selectFrom('revisions').select('via').execute()).every((r) => r.via === null)).toBe(true)
    expect((await b.db.selectFrom('publish_events').select('via').execute()).every((r) => r.via === null)).toBe(true)
  })
})
