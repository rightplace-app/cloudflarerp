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
4. **The address.** `saveTunnelAddress { "tunnelId": "…", "hostname": "app.example.com", "service": "http://localhost:3000" }` saves the tunnel's rule and the DNS record together and keeps
   the other rules. The person approves it in RightPlace. When the name already leads somewhere else, nothing is changed and you are told what is there: ask the person, and only on
   their yes call again with `"replaceDns": true`.
5. Say what `says` tells, then open the address and report what you see. A new address can take a minute.

For a rule with a path, or to take a rule out, read `getTunnelConfig` and send all rules back with `updateTunnelConfig`: what you leave out is gone. The DNS record stays when a rule is
taken out; delete it with `@rightplace/cloudflare-dns.deleteDnsRecord`.

## It does not open

`checkTunnelAddress { "hostname": "app.example.com" }` follows domain, DNS record, tunnel, connector and rule and tells the first thing that is wrong, in `says`. It changes nothing and does not
open the address, so with `ok: true` look at what the browser shows:

| You see | Look at |
|---|---|
| 502 | The connector runs, the app does not answer at `service`. Is it started, on that port, on the connector's computer? |
| A certificate error | The name is more than one level below the domain: the free certificate does not cover it |
| A login page | An Access application covers the name |

For an ordinary website use `why-a-site-does-not-open`.
