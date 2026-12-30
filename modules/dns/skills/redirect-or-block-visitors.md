---
name: redirect-or-block-visitors
description: Sends visitors of an old address to a new one, and blocks or questions unwanted visitors, with the rules of a Cloudflare domain.
---

# Redirect or block visitors

Both work only for names whose DNS record is proxied (`"proxied": true` in `listDnsRecords`). `@rightplace/cloudflare-dns.listZones {}` has the `zoneId`.

## Redirect

1. Read `listRedirects { "zoneId": "…" }`: the first rule that fits is used. Look also at the site itself: a redirect of the server or a WordPress plugin may do it already.
2. Open the target. Do not send people to a page that does not answer.
3. `saveRedirect`:
   - one page: `{ "zoneId": "…", "host": "example.com", "path": "/old", "to": "https://example.com/new" }`
   - a part with everything below it: add `"pathBegins": true`; it all goes to that one address
   - a whole domain, page by page: `{ "host": "old.com", "to": "https://new.com", "keepPath": true }`, and the same for `www.old.com`
   - `"status": 302` while the person is still trying it out. Browsers remember 301 and 308 for long.
4. The host must have a proxied record even when nothing else answers there. For a domain without a server a proxied `AAAA` to `100::` is enough.
5. Watch for circles: the new address must not be sent back.

## Block or question

1. Know what you want to stop first: `@rightplace/cloudflare-core.getUsage { "section": "audience", "filter": { "websites": ["…"] } }` shows paths, countries and answers. The site's own log knows more.
2. Read `listFirewallRules`.
3. Make the rule as narrow as the problem, and prefer `managed_challenge` (people pass, programs do not) to `block`:
   `{ "zoneId": "…", "name": "Question logins from abroad", "expression": "(http.request.uri.path eq \"/wp-login.php\" and ip.src.country ne \"CA\")", "action": "managed_challenge" }`
4. When you are not sure whom it meets, save it with `"action": "log"` or `"enabled": false` first.

Useful parts of an expression: `http.host eq "…"`, `http.request.uri.path contains "…"`, `starts_with(http.request.uri.path, "/…")`, `ip.src.country in {"XX" "YY"}`, `ip.src in {192.0.2.1 198.51.100.0/24}`, `cf.client.bot`
(known good bots), joined with `and`, `or`, `not`.

- Never lock the person out: ask for their own country and address before a rule about either. Do not block `cf.client.bot`: search engines are in it. A rule on the whole host also stops
  payment services and other programs that call the site.
- Afterwards open the address yourself and say what you see. `deleteRule` or `"enabled": false` takes a rule back.

Every change waits for the person's yes. To change a rule send all of it again with its `ruleId`. `permission_missing`: the person signs in to Cloudflare again under Manage account on the Overview.
