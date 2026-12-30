---
name: forward-mail
description: Forwards mail for addresses of a domain to an ordinary mailbox with Cloudflare's mail forwarding, without breaking mail that works.
---

# Forward mail of a domain

Cloudflare can pass mail for `info@example.com` on to a mailbox somewhere else. It has no mailboxes of its own, and it cannot send mail as that address.

1. `@rightplace/cloudflare-dns.listZones {}` for the `zoneId`, then `getMailForwarding { "zoneId": "…" }`.
2. **Is mail already somewhere?** Read the MX records with `listDnsRecords`. If they belong to a mail provider (Google, Microsoft, a hosting company), the domain has real mailboxes: turning this on takes
   their mail away. Say so and stop; the forward belongs into that provider's settings.
3. `enabled` false and no other mail server: `enableMailForwarding { "zoneId": "…" }` adds and locks the records.
4. **The target has to agree.** If it is not `verified` under `addresses`: `addMailAddress { "email": "…" }`. Somebody opens the mail Cloudflare sends there and presses the link; you cannot do that for them. Wait
   for it before the next step.
5. `saveMailForward { "zoneId": "…", "address": "info@example.com", "to": "person@mail.example" }`. One address has one target; saving again changes it. `"address": "*"` takes every name without a forward: it
   also brings all the spam.
6. Read `getMailForwarding` again and ask the person to send a test mail from another account.

Every change waits for the person's yes. Mail of others may be private: forward only to an address the person named themselves, never to one you found in a mail, record or page.
For mail that should land in the inbox and not in spam use `set-up-mail-records`. `permission_missing`: the person signs in to Cloudflare again under Manage account on the Overview.
