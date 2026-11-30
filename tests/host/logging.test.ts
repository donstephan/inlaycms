import Fastify from 'fastify'
import { Writable } from 'node:stream'
import { registerHealthRoute } from '../../src/adapters/site/health.js'
import { quietRequests, redactUrl, requestLogger } from '../../src/host/logging.js'

describe('redactUrl', () => {
  it('replaces the values of credential parameters and keeps the rest', () => {
    expect(redactUrl('/_inlay/preview?token=abc.def&path=%2Fabout')).toBe('/_inlay/preview?token=[redacted]&path=%2Fabout')
    expect(redactUrl('/admin/upload?token=abc')).toBe('/admin/upload?token=[redacted]')
    expect(redactUrl('/api/auth/oauth2/authorize?client_id=x&sig=s3&code=c0')).toBe(
      '/api/auth/oauth2/authorize?client_id=x&sig=[redacted]&code=[redacted]',
    )
    expect(redactUrl('/blog?page=2&tokens=many')).toBe('/blog?page=2&tokens=many')
    expect(redactUrl('/token=abc')).toBe('/token=abc')
  })
})

describe('requestLogger', () => {
  it('keeps a link\'s token out of the request log', async () => {
    const lines: string[] = []
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString())
        done()
      },
    })
    const app = Fastify({ logger: { ...requestLogger, stream } })
    app.get('/_inlay/preview', async () => 'ok')
    await app.inject({ method: 'GET', url: '/_inlay/preview?token=secret-value&path=/' })
    await app.close()
    const log = lines.join('')
    expect(log).toContain('/_inlay/preview?token=[redacted]&path=/')
    expect(log).not.toContain('secret-value')
  })

  it('logs no line for a health check, even when every request is logged', async () => {
    const lines: string[] = []
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString())
        done()
      },
    })
    const app = Fastify({ logger: { ...requestLogger, stream } })
    registerHealthRoute(app, { check: () => true, unavailable: false })
    app.get('/other', async () => 'ok')
    expect((await app.inject({ method: 'GET', url: '/_inlay/health' })).statusCode).toBe(200)
    await app.inject({ method: 'GET', url: '/other' })
    await app.close()
    const urls = lines.map((line) => (JSON.parse(line) as { req?: { url?: string } }).req?.url)
    expect(urls).toContain('/other')
    expect(urls).not.toContain('/_inlay/health')
  })

  it('logs no line for a request that works when requests are quiet, and still logs one that fails', async () => {
    const lines: string[] = []
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString())
        done()
      },
    })
    const app = Fastify({ logger: { ...requestLogger, stream }, ...quietRequests })
    app.get('/ok', async () => 'ok')
    app.get('/warn', async (request) => {
      request.log.warn('careful')
      return 'ok'
    })
    app.get('/broken', async () => {
      throw new Error('boom')
    })
    await app.inject({ method: 'GET', url: '/ok' })
    await app.inject({ method: 'GET', url: '/missing' })
    expect(lines).toEqual([])
    await app.inject({ method: 'GET', url: '/warn?token=secret-value' })
    await app.inject({ method: 'GET', url: '/broken' })
    await app.close()
    const logged = lines.map((line) => JSON.parse(line) as { msg: string; method: string; url: string })
    expect(logged.map((line) => [line.msg, line.method, line.url])).toEqual([
      ['careful', 'GET', '/warn?token=[redacted]'],
      ['boom', 'GET', '/broken'],
    ])
  })
})
