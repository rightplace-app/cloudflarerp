---
name: why-a-site-does-not-open
description: Find out why an address on Cloudflare does not open, or shows an error such as 502, 521, 522, 525, 526, 1016 or too many redirects. Reads only.
---

# Why a site does not open

Change nothing while you look. Follow the way a visitor takes, and stop at the first thing that is wrong.

1. **The exact address and what it shows.** Ask for the error number if the person did not give it. Open it yourself if you can.
2. **The domain.** `@rightplace/cloudflare-dns.listZones {}`: is the domain there, `status` `active`, `paused` false? `pending` means that the domain
   does not use Cloudflare's name servers yet; they are in `name_servers`.
3. **The record.** `@rightplace/cloudflare-dns.listDnsRecords { "zoneId": "…" }`: is there an A, AAAA or CNAME with this name? If not, does a `*` record
   cover it? A CNAME to a host that is gone gives error 1016.
4. **A tunnel.** Does the content end in `.cfargotunnel.com`? Its first part is the tunnel's id.
   `@rightplace/cloudflare-tunnels.getTunnel { "tunnelId": "…" }`: `status` `down` or `inactive` means that the connector on the server is not running.
   `@rightplace/cloudflare-tunnels.getTunnelConfig { "tunnelId": "…" }`: is there an ingress rule with this `hostname`? Without one the last rule answers, usually 404.
   The opposite is as common: a rule without a DNS record.
5. **Https.** For a proxied record read `ssl` in `@rightplace/cloudflare-dns.getZoneSettings { "zoneId": "…" }`.
6. **Who may enter.** A login page of Cloudflare, or 403: `@rightplace/cloudflare-security.listAccessApps {}` and the policies of the app with this domain.

| Shown | Usually means |
|---|---|
| Name not found | No record, or the domain is not active |
| 521 | The server refuses the connection: it is off, or its firewall blocks Cloudflare |
| 522 | The server does not answer: a wrong address or a firewall |
| 525 | `ssl` is `full` or `strict` and the server gives no https at all |
| 526 | `ssl` is `strict` and the server's certificate is not valid: expired, self-signed or for another name |
| Too many redirects | `ssl` is `flexible` and the server sends every visitor on to https |
| 1016 | The CNAME's target does not exist, or its tunnel is gone |
| 1033 | The tunnel has no running connector |
| 502 through a tunnel | The connector runs, but the program behind its rule does not answer |

**Answer in one sentence first**: what is wrong and where. Then what you read that shows it, then what would repair it. When you could not
see the cause, say up to where everything was right; do not present a guess as the finding. Repair only after the person said yes.
