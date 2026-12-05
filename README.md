# Cloudflare

Manage DNS, Workers, storage, tunnels, and Zero Trust using a Cloudflare connection assigned in Settings.

One repository for the Cloudflare family. Each folder is one member:

| Folder | Applet id | Name | Description |
| --- | --- | --- | --- |
| `cloudflare-core` | `@rightplace/cloudflare-core` | Cloudflare | Manage DNS, Workers, storage, tunnels, and Zero Trust using a Cloudflare connection assigned in Settings. |
| `cloudflare-dns` | `@rightplace/cloudflare-dns` | Cloudflare DNS | Zones, DNS records, zone settings, cache purge, development mode. |
| `cloudflare-security` | `@rightplace/cloudflare-security` | Cloudflare Zero Trust | Zero Trust Access: applications, policies, service tokens. |
| `cloudflare-storage` | `@rightplace/cloudflare-storage` | Cloudflare Storage | R2 buckets, D1 databases with table editor + SQL console, KV namespaces and keys, Hyperdrive configs. |
| `cloudflare-tunnels` | `@rightplace/cloudflare-tunnels` | Cloudflare Tunnels | Cloudflare Tunnel: list with live connector status, create/delete, ingress configuration. |
| `cloudflare-workers` | `@rightplace/cloudflare-workers` | Cloudflare Workers | Workers scripts (settings + secrets), Pages projects and deployments, Queues. |

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace. It holds no release package.

## Not in this repository yet

This source does not build from this repository alone. It imports, or is built with, the following, which are not included here.

Workspace packages:

- `@rightplace/applet-build`
- `@rightplace/applet-host-compat`
- `@rightplace/applet-sdk`
- `@rightplace/ui`
- `rp-applet-guest` (Rust crate, the guest SDK of the Applet's methods)

Shared folders of the workspace (`shared/`):

- `shared/cloudflare/`

Build setup:

- the workspace `package.json` and lockfile (third-party dependency versions) and `tsconfig.json` (path aliases)
- the Vite build configuration at the workspace root: `vite.config.cloudflare-core.ts`, `vite.config.cloudflare-dns.ts`, `vite.config.cloudflare-security.ts`, `vite.config.cloudflare-storage.ts`, `vite.config.cloudflare-tunnels.ts`, `vite.config.cloudflare-workers.ts`
- the Rust methods build script (`shared-native/build-rust-methods.mjs`) and the workspace `.cargo/config.toml`, which locates the guest crate

## License

Apache License 2.0. See [LICENSE](LICENSE).
