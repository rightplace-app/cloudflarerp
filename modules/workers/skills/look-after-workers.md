---
name: look-after-workers
description: Says which version of a Cloudflare Worker or Pages site is live, whether it fails, what it is connected to, and goes back to an earlier version after the person's yes.
---

# Look after Workers and Pages

## What is live?

- **Worker**: `@rightplace/cloudflare-workers.listWorkerVersions { "scriptName": "…" }`. `live` has the version, since when and by whom; `versions` the 25 newest, each with number, date and message.
  Two in `live` mean that a change is being let in bit by bit.
- **Pages**: `listPagesDeployments { "projectName": "…" }`, newest first; `getPagesProject` has the live one in `canonical_deployment`. Only `environment: "production"` is what visitors see.
- `listWorkers` has the names. `listWorkerFacts { "scriptNames": ["…"] }` (1 to 10) tells address, connected databases and buckets, and its schedule.

## Does it fail?

`@rightplace/cloudflare-core.getUsage { "section": "workers", "filter": { "workers": ["…"] }, "days": 7 }`: requests, errors and CPU time by day. Compare the day the errors began with the
date of the version that went live. The Worker's own log lines cannot be read here: `wrangler tail`, or Cloudflare's dashboard.

## Going back

1. Find the version that worked: the one before the errors began. Tell the person its number, date and message, and what is live now.
2. `rollbackWorker { "scriptName": "…", "versionId": "…", "message": "why" }`, or `rollbackPages { "projectName": "…", "deploymentId": "…" }`.
3. The person approves in RightPlace; everybody gets it at once. Do not repeat the call.
4. Read `listWorkerVersions` again and open the address. Report what you really see.

- Only the code goes back. Databases, buckets and secrets stay as they are: a version older than a change of the tables may not fit them any more. Say so when you see it.
- Cloudflare refuses when a secret was changed since that version. Tell the person which; use `"evenIfSecretsChanged": true` only after they said yes to exactly that.

## Secrets

`listWorkerSecrets` has names only; nobody can read a value back. `putWorkerSecret` replaces one and takes effect at once. The person should type a secret into the Worker's page themselves:
do not ask for it in the conversation.

New code cannot be sent from here: use `wrangler deploy` in the project.
