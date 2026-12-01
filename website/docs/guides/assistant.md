---
title: Connect your assistant
---

# Connect your assistant

How an editor connects an AI assistant such as Claude to a running site over MCP, and what the assistant can and can't do. Read this when you hand a site to its owner.

Editors run the site from an AI assistant such as Claude, through the MCP server at `https://<your-site>/mcp`.

1. **First run.** Open `https://<your-site>/admin`. With no users yet, it sends you to `/admin/setup`, where you create the owner account. On a server without a browser, `inlaycms create-owner --email <email> --name <name>` does the same and reads the password from stdin. If you are locked out of the only owner account, run `inlaycms reset-password --email <email>` on the server to set a new password.
2. **Connect.** Add `https://<your-site>/mcp` to your assistant as a custom connector. In Claude Code, that's `claude mcp add --transport http inlay https://<your-site>/mcp`.
3. **Log in.** The assistant opens the Inlay login page. Sign in with your Inlay account, then allow the assistant on the consent page. The consent page names the assistant and where it will send you back to, so check both before you allow it.

Every change the assistant makes is a draft with a preview link. Nothing goes live until you confirm a publish, either in the assistant or on the confirmation page it links to.

`describe_site` tells the assistant the name of the release the site runs and, per type, how many published pages and entries are missing something the site now requires (a required field a release added after they were published). `list_gaps` lists those pages and entries with each missing field, so the assistant can fill them in and publish again. Content a release hid (types or languages the site no longer has) isn't readable over MCP; `describe_type` on such a type says it is hidden. Releases can't be pushed or activated over MCP.

To change wording that appears in many places, such as a product name or a button's call to action, `find_text` finds a phrase in every page, global and entry, in every language. It ignores case and accents and matches whole words. It searches text, rich text and button and link labels, but not link addresses, image alt text, or the words of pages designed in code (those are in the site's templates, so only a developer can change them). Each match comes with its field path, the exact way it's written and numbered occurrences with a snippet around each. The assistant then changes each document with `update_document`, using a change like `{ path, find, replace }` that swaps just that text inside the field and keeps the rest of it, its formatting and its links as they are. Adding `occurrences` changes only some of them. Each document becomes its own draft, so you can preview and publish them like any other change.

`get_analytics` gives the assistant the numbers on the admin's [Analytics](/docs/guides/admin#analytics) screen: totals, requests by hour or by day, and the top pages, each with the page or entry at that address now, so the assistant can open it with `get_document`. It takes a number of days back, up to as long as the host keeps daily counts, and counts by hour for up to 7 days. With it, an assistant can tell you which pages people read most, or whether there were server errors after a release, and start with those pages when it fills in missing translations or image descriptions.

The manual check against Claude clients is in `docs/mcp-acceptance.md`.

## What an assistant may do

Each assistant, and each API key, has an access level. You choose it on the consent page when you allow an assistant ("How much may the assistant do?"), and for a key when you create it under Account. You can change it later under Account, in Assistants and API keys, and it applies to the assistant's next request: it doesn't need to connect again.

- **Read only**: read the site, including drafts, and nothing else. `describe_site`, `describe_type`, `get_document`, `search_entries`, `find_text`, `list_gaps`, `list_revisions`, `diff_revisions`, `list_media`, `list_redirects`, `list_pending_changes`, `get_preview_link` and `get_analytics`.
- **Drafts only**: everything in Read only, and write drafts. It adds `update_document`, `create_entry`, `create_translation`, `restore_revision`, `upload_media_from_url` and `request_media_upload`. No page visitors see changes until you publish it yourself. One thing is public at once: a file it uploads can be opened at its own address straight away, though no page shows it until a page that uses it is published.
- **Everything**: everything in Drafts only, and delete, change redirects, and publish once you confirm. It adds `publish`, `unpublish`, `delete_entry`, `delete_media`, `set_media_alt`, `create_redirect` and `delete_redirect`.

A tool the level doesn't allow isn't offered to the assistant at all. Publishing asks you to confirm at every level that can publish. Assistants connected and keys made before access levels existed keep Everything. A key made with `inlaycms create-token` is Everything unless you pass `--access`; see [create-token](/docs/reference/cli#create-token). A push token can't read or change content, so it has no level.

## Disconnecting an assistant

Under Account, Assistants lists the assistants you have allowed. Choose Disconnect to end one's access straight away. It can ask to connect again, and you will see the consent page again. Revoke an API key in the same screen to stop it.

## Which assistant made a change

A version an assistant or an API key saves, and a publish or unpublish it makes, is recorded with its name. Other changes it makes (deleting an entry, uploading or deleting media, changing alt text, adding or removing redirects) don't carry its name. History shows the name in the How column, the editor says it beside who saved the draft, the dashboard's recent activity says "using" the assistant, and `list_revisions` returns it as `via`. A publish you confirm yourself on the confirmation page the assistant links to is recorded as your own action, not the assistant's.
