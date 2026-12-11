# Cloudflare for RightPlace

Manage DNS, Workers, storage, tunnels, and Zero Trust using a Cloudflare connection assigned in Settings.

Applet id: `@rightplace/cloudflare-core`, the head of a family of six Applets released as one package:

| Folder | Applet id | Name | Description |
| --- | --- | --- | --- |
| `.` | `@rightplace/cloudflare-core` | Cloudflare | Manage DNS, Workers, storage, tunnels, and Zero Trust using a Cloudflare connection assigned in Settings. |
| `modules/dns` | `@rightplace/cloudflare-dns` | Cloudflare DNS | Zones, DNS records, zone settings, cache purge, development mode. |
| `modules/security` | `@rightplace/cloudflare-security` | Cloudflare Zero Trust | Zero Trust Access: applications, policies, service tokens. |
| `modules/storage` | `@rightplace/cloudflare-storage` | Cloudflare Storage | R2 buckets, D1 databases with table editor and SQL console, KV namespaces and keys, Hyperdrive configs. |
| `modules/tunnels` | `@rightplace/cloudflare-tunnels` | Cloudflare Tunnels | Cloudflare Tunnel: list with live connector status, create and delete, ingress configuration. |
| `modules/workers` | `@rightplace/cloudflare-workers` | Cloudflare Workers | Workers scripts (settings and secrets), Pages projects and deployments, Queues. |

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace.

## Building

This folder uses RightPlace's in-app layout: the head's `page/` and `backend/` at the root, each member's under
`modules/<folder>/`. Add the folder in the app and develop or build it there; the head's `package.members` lists
the members. Releases are written into `release/`.

The backends name the Rust crate `rp-applet-guest`, resolved from a `rightplace-project` checkout beside this
repository's parent folder (`.cargo/config.toml`). It is not published yet.

## License

Apache License 2.0. See [LICENSE](LICENSE).
