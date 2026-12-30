---
name: build-dashboard
description: Makes or changes a dashboard about a website, Worker, R2 bucket or D1 database of a Cloudflare account, with the metrics that fit, and tells the person what it shows.
---

# Build a Cloudflare dashboard

A dashboard shows Cloudflare's statistics: requests, visits, failures, countries, paths, Workers, R2, D1. The Overview (`main`) is always there. What you make
stands below it in the left sidebar at once, for the person and on their other devices. Making one changes nothing at Cloudflare.

## "I want to see how example.com does"

1. `@rightplace/cloudflare-core.getDashboards {}`. When one about that website is there (`filter.websites`), use it and go to step 3.
2. `@rightplace/cloudflare-core.saveDashboard { "name": "example.com", "filter": { "websites": ["example.com"] } }`. That is all: without `metrics` it gets the ones that
   fit a website. For a Worker, bucket or database the same with `workers`, `buckets` or `databases`.
   - Not sure of the name? `@rightplace/cloudflare-dns.listZones {}` has the websites. An error names the right filter when you gave an address such as `shop.example.com`:
     then `{ "websites": ["example.com"], "hosts": ["shop.example.com"] }`.
3. Read the numbers yourself, with the same filter: `@rightplace/cloudflare-core.getUsage { "section": "websites", "filter": { "websites": ["example.com"] } }`, and `"section": "audience"`
   for paths, countries and answers.
4. Show it: `rprp open --target <resourceId>`, and say the dashboard's name in the sidebar under Overview.
5. Answer in a few lines: requests and visits against the days before, what fails and why, where the visits come from. Say what stands out; leave out what is ordinary.

## Other questions

| They ask for | Give |
|---|---|
| "only the blog" | `filter: { "websites": ["example.com"], "paths": ["/blog"] }` |
| "visits from Canada and the US" | add `"countries": ["CA", "US"]` |
| "what fails" | `metrics: ["failed", "codeDays", { "metric": "paths", "filter": { "statuses": ["5xx"] }, "title": "Paths that fail" }, "codes"]` |
| "mobile against desktop" | two of one metric, each with its `devices` and a `title` |
| "how is our API doing" | `filter: { "workers": ["api"] }` |
| "one page for all our shops" | several `websites`; it then also compares them |

- `@rightplace/cloudflare-core.listMetrics {}` has every metric, its shape and the filter fields it follows. Use only these ids.
- A metric's own filter goes before the dashboard's, field by field.
- `metrics` are laid out for you: numbers first, then days, then lists. 6 to 15 are enough.
- `days` is 2 to 30, 14 when not given. Cloudflare keeps about a month, so 30 days have nothing to compare with.
- `visits` are page visits, not different people. Requests of programs and bots count too.

## Changing one

`saveDashboard` with `dashboardId` changes only what you give. `add` puts metrics below what is there and runs at once. `metrics` or `reset` lays the dashboard out anew, and
`deleteDashboard` deletes it: both wait for the person's yes, so add rather than replace on a dashboard you did not make. Never write `rows`.

`{ "missing": true }` from `getUsage`: the connection may not read statistics. Say so; the person changes it under Manage account on the Overview.
