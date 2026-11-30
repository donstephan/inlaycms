import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { registerHealthRoute } from '../../src/adapters/site/health.js'
import { inlay, type InlayOptions } from '../../src/adapters/site/plugin.js'
import { canRead, openDatabase } from '../../src/core/db/connection.js'
import { appOptions, makeApp } from '../helpers/app.js'

const open: FastifyInstance[] = []

afterEach(async () => {
  await Promise.all(open.splice(0).map((a) => a.close()))
})

async function appWith(opts: Partial<InlayOptions>): Promise<FastifyInstance> {
  const app = Fastify()
  open.push(app)
  await app.register(inlay, await appOptions(opts))
  return app
}

describe('canRead', () => {
  it('is true for an open database', async () => {
    const db = openDatabase(':memory:')
    expect(canRead(db)).toBe(true)
    await db.destroy()
  })

  it('is true inside a transaction open on the same connection', async () => {
    const db = openDatabase(':memory:')
    await db.transaction().execute(async () => {
      expect(canRead(db)).toBe(true)
    })
    await db.destroy()
  })

  it('is false once the connection is closed', async () => {
    const db = openDatabase(':memory:')
    // Kysely closes only a connection it has used.
    await sql`select 1`.execute(db)
    await db.destroy()
    expect(canRead(db)).toBe(false)
  })

  it('is true while another connection holds the write lock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'inlay-health-'))
    const writer = openDatabase(join(dir, 'test.db'))
    const reader = openDatabase(join(dir, 'test.db'))
    try {
      await sql`create table probe (id integer)`.execute(writer)
      await sql`begin immediate`.execute(writer)
      const started = Date.now()
      expect(canRead(reader)).toBe(true)
      expect(Date.now() - started).toBeLessThan(1000)
    } finally {
      await writer.destroy()
      await reader.destroy()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('GET /_inlay/health', () => {
  it('answers 200 {"status":"ok"} for a site that is serving', async () => {
    const { app } = await makeApp()
    open.push(app)
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
    expect(res.headers['content-type']).toMatch(/^application\/json/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('answers 200 for a host with no site yet', async () => {
    const app = await appWith({ noSite: 'empty' })
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
  })

  it('answers 503 {"status":"unavailable"} for a site that is down', async () => {
    const app = await appWith({ noSite: 'unavailable' })
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ status: 'unavailable' })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('answers 503 when the database cannot be read', async () => {
    const app = Fastify()
    open.push(app)
    registerHealthRoute(app, { check: () => false, unavailable: false })
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ status: 'unavailable' })
  })

  it('answers 503 when the check throws', async () => {
    const app = Fastify()
    open.push(app)
    registerHealthRoute(app, {
      check: () => {
        throw new Error('x')
      },
      unavailable: false,
    })
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ status: 'unavailable' })
  })

  it('answers without the site password', async () => {
    const { app, core, owner } = await makeApp({ withOwner: true })
    open.push(app)
    await core.setSitePassword('letmein123', owner)
    await core.setSiteLock(true, owner)
    expect((await app.inject({ url: '/' })).statusCode).toBe(401)
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('answers HEAD and ignores a query string', async () => {
    const { app } = await makeApp()
    open.push(app)
    const head = await app.inject({ method: 'HEAD', url: '/_inlay/health' })
    expect(head.statusCode).toBe(200)
    expect(head.body).toBe('')
    const probe = await app.inject({ url: '/_inlay/health?probe=1' })
    expect(probe.statusCode).toBe(200)
    expect(probe.json()).toEqual({ status: 'ok' })
  })

  it('is not served by a forced preview', async () => {
    const app = await appWith({ preview: 'forced', release: { id: 'rel-staged', name: 'Staged' } })
    const res = await app.inject({ url: '/_inlay/health' })
    expect(res.body).not.toContain('"status":"ok"')
    expect(res.statusCode).not.toBe(200)
  })
})
