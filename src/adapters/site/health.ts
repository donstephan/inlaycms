import type { FastifyInstance } from 'fastify'

const PATH = '/_inlay/health'

export function registerHealthRoute(app: FastifyInstance, opts: { check: () => boolean; unavailable: boolean }): void {
  app.get(PATH, { logLevel: 'silent' }, async (_request, reply) => {
    let healthy = !opts.unavailable
    if (healthy) {
      try {
        healthy = opts.check()
      } catch {
        healthy = false
      }
    }
    return reply
      .code(healthy ? 200 : 503)
      .header('cache-control', 'no-store')
      // Its own policy, so the site's (which can need a database read) is never looked up for a health check.
      .header('content-security-policy', "default-src 'none'")
      .type('application/json; charset=utf-8')
      .send(healthy ? '{"status":"ok"}' : '{"status":"unavailable"}')
  })
}
