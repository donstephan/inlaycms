// What the image's HEALTHCHECK runs: asks the host on its own port whether it is healthy. Exit 0 when it answers 200.
const port = (process.env.INLAY_PORT ?? '').trim() || '3000'
const configured = (process.env.INLAY_HOST ?? '').trim()
const address = !configured || configured === '0.0.0.0' || configured === '::' ? '127.0.0.1' : configured
const host = address.includes(':') ? `[${address}]` : address

try {
  const response = await fetch(`http://${host}:${port}/_inlay/health`, { signal: AbortSignal.timeout(4000) })
  if (response.status !== 200) {
    console.error(`health check: answered ${response.status}`)
    process.exit(1)
  }
} catch (error) {
  const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.code ?? error.cause.message})` : ''
  console.error(`health check: ${error instanceof Error ? error.message : error}${cause}`)
  process.exit(1)
}
