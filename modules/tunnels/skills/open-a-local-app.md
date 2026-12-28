---
name: open-a-local-app
description: Makes a program on someone's own computer or server reachable under a public address with a Cloudflare Tunnel, and finds out why such an address does not open.
---

# Open a local app to the world with a tunnel

Three things have to fit: a **connector** (`cloudflared`) that runs beside the app, a **rule** in the tunnel, and a **DNS record** for the address.

1. **What and where?** The app's address as the connector sees it (`http://localhost:3000`), and the public name (`app.example.com`). The domain must be in `@rightplace/cloudflare-dns.listZones`.
   Everybody can then open it. If it should not be public, protect it first: an Access application with `@rightplace/cloudflare-security.createAccessApp` and a policy.
2. **The tunnel.** `@rightplace/cloudflare-tunnels.listTunnels {}`; take one whose connector runs where the app is, else `createTunnel { "name": "…" }`.
3. **The connector.** `status: "healthy"` means it runs. For a new tunnel the person starts it: Cloudflare's dashboard, Zero Trust > Networks > Tunnels > the tunnel, shows the command with its
   secret token. Do not ask for that token and do not run the command for them.
4. **The rule.** Read `getTunnelConfig { "tunnelId": "…" }` and keep every rule that is there. Put yours before the last one, which has no `hostname`:
   `updateTunnelConfig { "tunnelId": "…", "config": { "ingress": [ …the others…, { "hostname": "app.example.com", "service": "http://localhost:3000" }, { "service": "http_status:404" } ] } }`.
   The call replaces the whole configuration: what you leave out is gone.
5. **The DNS record.** A CNAME from the name to `<tunnel id>.cfargotunnel.com`, `"proxied": true`, with `@rightplace/cloudflare-dns.changeDnsRecords`. Look first whether something answers at that name now.
6. The person approves both changes in RightPlace. Then open the address and report what you see.

## It does not open

| You see | Look at |
|---|---|
| Error 1033, or tunnel `inactive` / `down` | The connector does not run. The person starts it |
| 502 | The connector runs, the app does not answer at the rule's `service` address or port |
| 404 at once | No rule for that `hostname`, or it stands after the last rule |
| Name not found | The CNAME is missing, or points to another tunnel's id |
| A login page | An Access application covers the name |

For an ordinary website use `why-a-site-does-not-open`.
