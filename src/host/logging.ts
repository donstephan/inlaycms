import { LogController, type FastifyBaseLogger, type FastifyReply, type FastifyRequest } from 'fastify'
import type { IncomingMessage } from 'node:http'

/** Query values that are credentials: preview and upload links (`token`), and the OAuth sign-in's `code` and `sig`. */
const SECRET_PARAMS = /([?&](?:token|code|sig)=)[^&#]*/gi

/** `url` with the values of its credential parameters replaced, so a link that signs someone in never reaches a log. */
export function redactUrl(url: string): string {
  return url.replace(SECRET_PARAMS, '$1[redacted]')
}

/** The host's request logging: Fastify's own request line, with the address redacted. */
export const requestLogger = {
  serializers: {
    req(request: FastifyRequest) {
      return {
        method: request.method,
        url: redactUrl(request.url),
        version: [request.headers?.['accept-version']].flat()[0],
        host: request.host,
        remoteAddress: request.ip,
        remotePort: request.socket?.remotePort,
      }
    },
  },
}

/** Fastify's own log lines without the ones every request writes: only a request that fails is logged. */
class QuietLogController extends LogController {
  override incomingRequest(): void {}

  override requestCompleted(error: Error | null | undefined, request: FastifyRequest, reply: FastifyReply): void {
    if (error) super.requestCompleted(error, request, reply)
  }

  override routeNotFound(): void {}
}

/**
 * Fastify options for a host that logs no line per request (INLAY_REQUEST_LOG off). Warnings and errors are still
 * logged, and each line a request writes names its method and redacted address, since no request line does.
 */
export const quietRequests = {
  logController: new QuietLogController(),
  childLoggerFactory(logger: FastifyBaseLogger, bindings: Record<string, unknown>, opts: object, raw: IncomingMessage) {
    return logger.child({ ...bindings, method: raw.method, url: redactUrl(raw.url ?? '') }, opts)
  },
}
