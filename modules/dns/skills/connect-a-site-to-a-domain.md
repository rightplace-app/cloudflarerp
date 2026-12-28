---
name: connect-a-site-to-a-domain
description: Point a domain or subdomain at a website or server through Cloudflare DNS, without breaking what answers there now.
---

# Connect a website to a domain

## Steps

1. Learn the two ends. **The name**: `example.com`, or a part such as `shop.example.com`. **The target**: an IP address, or a host name the
   hosting company gave. Read it from the site's own Applet or the person's text; ask if you do not have it. Do not guess an address.
2. Find the zone with `@rightplace/cloudflare-dns.listZones {}`. If the domain is not in the list, it is not in this Cloudflare account: stop and say so.
3. Read `@rightplace/cloudflare-dns.listDnsRecords { "zoneId": "…" }` and look at every record with exactly that name.
   - An A, AAAA or CNAME there answers now: something is live. Tell the person what it points to and that it will be replaced.
   - MX and TXT at the same name belong to mail and proofs of ownership. Leave them.
   - A CNAME can be the only record of its name. At the domain itself Cloudflare also accepts a CNAME and answers with its addresses.
4. Prepare the change: an address becomes A (or AAAA), a host name becomes CNAME. Change the record that is there (`patches`) rather than
   deleting and adding. Usually `www` goes along: a CNAME from `www` to the domain, if the person wants it.
5. Proxied or not? `"proxied": true` hides the server's address and gives Cloudflare's certificate and cache. Keep what the record has now. For
   a new one: proxied for a website; not proxied when the hosting company says so, or while it still has to issue its own certificate, and never
   for mail, SSH or FTP.
6. If proxied, read `@rightplace/cloudflare-dns.getZoneSettings { "zoneId": "…" }` and look at `ssl`. `flexible` with a server that sends visitors on
   to https makes an endless loop; `full` or `strict` needs a certificate on the server. Say what you see. It applies to the whole domain, so change
   it only when the person asked for that.
7. Send all of it in one call: `@rightplace/cloudflare-dns.changeDnsRecords`. The person approves it in RightPlace; do not repeat the call.
8. Tell the person what to do on the other side: the server must know the name too (its site address, virtual host or certificate). Then open
   the address and report what you really see.

If it does not open, use the skill `why-a-site-does-not-open`.
