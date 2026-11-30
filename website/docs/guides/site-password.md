---
title: Site password
---

# Site password

How an owner locks a whole site behind one shared password, for a site that isn't launched yet or a staging copy.

An owner can lock the whole public site behind one shared password from the admin's **Security** page, for a site that isn't launched yet or a staging copy. While the lock is on, every public request gets a neutral password screen instead: pages, media, the sitemap and the site's own routes. After the right password the visitor returns to the page they asked for, and stays unlocked in that browser for 30 days, or until an owner changes the password. People signed in to the admin skip the screen. Someone opening a preview link skips it for the page the link was made for, with its media and the public files at the site's root, and for no other page (a link to a staged release opens that whole release). `robots.txt` answers `Disallow: /` while the site is locked.

These stay reachable without the password: the admin (`/admin`), sign-in (`/api/auth`), MCP (`/mcp` and `/.well-known/*`), the site's files at their `/public/` addresses (the same files at the site root, such as `/privacy-policy.pdf`, are behind the password), and Inlay's own `/_inlay/*` paths. A load balancer's health check needs nothing, because `/_inlay/health` is one of those paths. To keep one of the site's own routes open, such as a webhook, list its path in the site's `publicPaths`. Entries are exact paths, so `/hooks/payments` doesn't open `/hooks/payments/x`:

```ts
export const site = defineSite({
  ...,
  routes: [defineRoute({ method: 'POST', path: '/hooks/payments', handler: async () => ({ body: 'ok' }) })],
  publicPaths: ['/hooks/payments'],
})
```

While the lock is on, every response carries `X-Robots-Tag: noindex`, and what unlocked visitors get is sent as `Cache-Control: private` instead of `public`, so CDNs and proxies don't store it. The password screen itself is `no-store`. With the lock off, responses are exactly as described above.

A CDN keeps whatever it cached while the site was public until it's purged, and Inlay can't purge it. Turn the lock on before the site is ever public, or purge the CDN after locking a site that was public.

