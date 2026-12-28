// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import CloudflareCorePage from "../../components/CloudflareCorePage.js";
import { CloudflareFrame } from "../../shared/cloudflare/components/CloudflareFrame.js";
import { openPage, type Answers } from "../../shared/cloudflare/pages/__tests__/harness.js";
import { FILTER_FIELDS, inWords, together } from "../../shared/cloudflare/lib/dashboards.js";
import { change, FIELDS_OF, short, WIDGETS } from "../widgets.js";

let page: Awaited<ReturnType<typeof openPage>>;
afterEach(() => page?.close());
beforeAll(() => { for (const side of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"]) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 900 }); });

const days = ["2026-12-27", "2026-12-28"];
const usage: Record<string, unknown> = {
  websites: {
    websites: 2, requests: 1500, failed: 300, visits: 40, bytes: 2_001_000, before: { requests: 1000, visits: 50, bytes: 1 },
    days: days.map((date) => ({ date, requests: 750, visits: 20, bytes: 1_000_500, sites: { "shop.test": 500, "blog.test": 250 } })),
    sites: [{ name: "shop.test", requests: 1000, visits: 30, bytes: 2_000_000, failed: 300, mostly: 521 }, { name: "blog.test", requests: 500, visits: 10, bytes: 1000, failed: 1, mostly: 500 }],
  },
  audience: {
    requests: 1500, cached: 375, paths: [{ name: "/cart", requests: 900, visits: 9 }], hosts: [], countries: [{ name: "CA", requests: 1400, visits: 9 }], codes: [{ name: "404", requests: 15, visits: 0 }], devices: [], browsers: [],
    days: days.map((date) => ({ date, fine: 700, moved: 0, refused: 40, failed: 10 })),
  },
  workers: { requests: 20000, errors: 3, before: { requests: 20000, errors: 0 }, days: days.map((date) => ({ date, requests: 10000, errors: 1 })), workers: [{ name: "api", requests: 20000, errors: 3, cpuMs: 4.595 }] },
  r2: { bytes: 5e9, count: 1, buckets: [{ name: "media", bytes: 5e9, files: 3 }], before: { bytes: 0 } },
  d1: { days: days.map((date) => ({ date, rowsRead: 5e6, rowsWritten: 10 })) },
  durableObjects: { days: days.map((date) => ({ date, requests: 9, errors: 2 })) },
};

interface Kept { id: string; name: string; days: number; filter: Record<string, string[]>; rows: unknown[] }
let count = 0;
const rowOf = (...metrics: Array<string | object>) => ({ id: `r${++count}`, height: 200, item: { kind: "group", id: `g${count}`, direction: "row", shares: metrics.map(() => 1), items: metrics.map((data) => ({ kind: "widget", id: `w${++count}`, data: typeof data === "string" ? { metric: data } : data })) } });
/** The backend's dashboards in small. */
function backend(more: Kept[] = []): { all: Kept[]; answers: Answers } {
  const all: Kept[] = [{ id: "main", name: "Overview", days: 14, filter: {}, rows: [rowOf("requests", "visits", "failed", "workerRequests", "stored"), rowOf("failing", "workers", "d1Read")] }, ...more];
  return {
    all,
    answers: {
      getConfig: () => ({ accounts: [{ id: "a1", name: "Acme" }], defaultAccountId: "a1", capabilities: {} }),
      checkConnection: () => ({ status: "connected" }),
      getUsage: ({ section }) => usage[section as string],
      getDashboards: () => ({ dashboards: all }),
      saveDashboard: ({ dashboardId, ...given }) => {
        let one = all.find((d) => d.id === dashboardId);
        if (!one) all.push(one = { id: "d1", name: "", days: 14, filter: {}, rows: [rowOf("requests", "paths")] });
        Object.assign(one, given, given.metrics && { rows: [] });
        return { dashboard: one };
      },
      deleteDashboard: ({ dashboardId }) => { all.splice(all.findIndex((d) => d.id === dashboardId), 1); return { deleted: dashboardId }; },
      "@rightplace/cloudflare-dns.listZones": () => [{ name: "shop.test" }, { name: "blog.test" }],
    },
  };
}
const Page = ({ ctx }: { ctx: AppletCtx }) => createElement(CloudflareFrame, { ctx, slug: "cloudflare-core", children: createElement(CloudflareCorePage, { ctx }) });
const open = async (answers: Answers, seed: unknown = null) => { page = await openPage(Page, "cloudflare-core", answers, {}, "R1", seed); await page.settle(80); };
const card = (title: string) => {
  const found = page.container.querySelector<HTMLElement>(`[data-rp-type="cloudflare.dashboard-metric"][data-rp-label="${title}"]`);
  if (!found) throw new Error(`no widget ${title}`);
  return found;
};
const asked = () => page.calls.filter((c) => c.method === "getUsage").map((c) => c.params);
const menuRows = () => { const block = page.sidebar.model!.body[0]; return block.type === "list" ? block : null!; };
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const shownNow = () => page.container.querySelector<HTMLElement>(".comp-cloudflare-overview")?.dataset.rpLabel;

describe("the Overview", () => {
  it("shows the account's numbers, each question asked once", async () => {
    await open(backend().answers);
    expect(card("Website requests").textContent).toContain("1,500");
    expect(card("Website requests").textContent).toContain("▲ 50% vs the 14 days before");
    expect(card("Visits a day").textContent).toContain("▼ 20%");
    expect(card("Failed requests (5xx)").textContent).toContain("20.0% of all requests");
    expect(card("Busiest Workers").textContent).toContain("4.6 ms");
    expect(card("Websites that fail").textContent).toContain("shop.test30%Server refuses (521)");
    expect(card("Websites that fail").textContent).not.toContain("blog.test");
    expect(asked().map((p) => p.section).sort()).toEqual(["d1", "r2", "websites", "workers"]);
    await page.press("Refresh");
    expect(asked()).toHaveLength(8);
  });

  it("says what is missing when the connection may not read statistics, and measures the buckets itself", async () => {
    const { all, answers } = backend();
    all[0].rows = [rowOf("requests", "stored", "buckets")];
    await open({ ...answers,
      getUsage: ({ section }) => (section === "r2" ? { bytes: 5e9 } : { missing: true }),
      "@rightplace/cloudflare-storage.listBuckets": () => [{ name: "small" }, { name: "big" }],
      "@rightplace/cloudflare-storage.listBucketFacts": ({ buckets }) => (buckets as string[]).map((bucket) => ({ bucket, bytes: bucket === "big" ? 4e9 : 1e9 })),
    });
    expect(page.container.textContent).toContain("needs Account Analytics (Read)");
    expect(card("Website requests").textContent).toContain("No permission to read this");
    expect(page.last("@rightplace/cloudflare-storage.listBucketFacts")).toEqual({ buckets: ["small", "big"] });
  });

  it("shows a failure in its own widgets only, and a metric it does not know as such", async () => {
    const { all, answers } = backend();
    all[0].rows.push(rowOf("fromTheFuture"));
    await open({ ...answers, getUsage: ({ section }) => { if (section === "d1") throw new Error("Cloudflare is slow"); return usage[section as string]; } });
    expect(card("D1 rows read").textContent).toContain("Cloudflare is slow");
    expect(card("Website requests").textContent).toContain("1,500");
    expect(card("fromTheFuture").textContent).toContain("does not know this metric");
  });

  it("keeps what the person arranged", async () => {
    const { all, answers } = backend();
    await open(answers);
    await page.press("Edit");
    await page.press("Add metric");
    await page.press("Top countries", document.querySelector(".comp-cloudflare-overview__chooser")!);
    await page.settle(700);
    await page.press("Done");
    expect(card("Top countries").textContent).toContain("Canada");
    expect(page.last("saveDashboard")!.dashboardId).toBe("main");
    expect(JSON.stringify(all[0].rows)).toContain('"countries"');
  });

  it("asks for an account before anything else when none is chosen", async () => {
    await open({ ...backend().answers, getConfig: () => ({ accounts: [], accountsError: "no", capabilities: {} }) });
    expect(page.container.textContent).toContain("Active account");
    expect(asked()).toEqual([]);
  });
});

describe("more dashboards", () => {
  const shop: Kept = { id: "d9", name: "Our shop", days: 7, filter: { websites: ["shop.test"] }, rows: [rowOf("requests", { metric: "paths", filter: { statuses: ["5xx"] }, title: "Paths that fail" }, "workerRequests")] };
  const copy = () => structuredClone(shop);

  it("makes one about a website with the + beside Overview, and shows it", async () => {
    const { answers } = backend();
    await open(answers);
    expect(menuRows().items[0]).toMatchObject({ label: "Overview", actions: [{ id: "new-dashboard", icon: "Plus" }] });
    await page.menu({ type: "itemAction", blockId: "cloudflare-main", id: "cloudflare-core", actionId: "new-dashboard" });
    const modal = document.querySelector(".comp-cloudflare-new-dashboard")!;
    await expect(page.press("Create", modal)).rejects.toThrow("disabled");
    await page.type(field("Search Websites"), "SHOP");
    await page.click([...document.querySelectorAll('[role="option"]')].find((one) => one.textContent === "shop.test"));
    expect(document.querySelector<HTMLInputElement>("#cloudflare-dashboard-name")!.value).toBe("shop.test");
    await page.press("Create", modal);
    await page.settle(80);
    expect(page.last("saveDashboard")).toEqual({ name: "shop.test", filter: { websites: ["shop.test"] } });
    expect(shownNow()).toBe("shop.test");
    expect(menuRows().items.map((row) => row.label)).toEqual(["Overview", "shop.test"]);
    expect(menuRows().selected).toEqual(["dashboard:d1"]);
    // Every question is about that website now.
    expect(asked().slice(-2)).toEqual([{ section: "websites", days: 14, filter: { websites: ["shop.test"] } }, { section: "audience", days: 14, filter: { websites: ["shop.test"] } }]);
  });

  it("opens the one the menu or another page asks for; each metric follows what fits it", async () => {
    await open(backend([copy()]).answers, { dashboard: "d9" });
    expect(shownNow()).toBe("Our shop");
    expect(page.container.textContent).toContain("Only shop.test");
    expect(card("Paths that fail").textContent).toContain("5xx");
    expect(asked()).toEqual([
      { section: "websites", days: 7, filter: { websites: ["shop.test"] } },
      { section: "audience", days: 7, filter: { websites: ["shop.test"], statuses: ["5xx"] } },
      { section: "workers", days: 7 },
    ]);
    await page.menu({ type: "select", blockId: "cloudflare-main", id: "cloudflare-core", ids: [], modified: false });
    expect(shownNow()).toBe("Overview");
  });

  it("filters a whole dashboard", async () => {
    await open(backend().answers);
    await page.press("Filter");
    const modal = document.querySelector<HTMLElement>(".comp-cloudflare-filter")!;
    await page.press("5xx", modal);
    await page.type(field("Countries"), "ca");
    field("Countries")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await page.settle(20);
    await page.press("Apply", modal);
    expect(page.last("saveDashboard")).toEqual({ dashboardId: "main", filter: { countries: ["CA"], statuses: ["5xx"] } });
    expect(page.container.textContent).toContain("Only CA, 5xx");
    // The Workers know no countries: their numbers stay.
    expect(asked().filter((p) => p.section === "workers")).toHaveLength(1);
    expect(asked().at(-1)).toEqual({ section: "websites", days: 14, filter: { countries: ["CA"], statuses: ["5xx"] } });
  });

  it("shows at once what an agent made, renames and deletes", async () => {
    const { all, answers } = backend();
    const heard = new Set<() => void>();
    const menus = new Map<string, Array<{ id?: string; label?: string }>>();
    page = await openPage(({ ctx }) => {
      const sdk = ctx.sdk as unknown as Record<string, unknown>;
      sdk.resourceEvents ??= { on: (hear: () => void) => { heard.add(hear); return () => heard.delete(hear); } };
      (sdk.workspaces as Record<string, unknown>).openSidebarMenu = async (token: string, items: Array<{ id?: string; label?: string }>) => { menus.set(token, items); };
      return createElement(Page, { ctx });
    }, "cloudflare-core", answers);
    await page.settle(80);
    all.push(copy());
    heard.forEach((hear) => hear());
    await page.settle(40);
    await page.settle(80); // the menu is sent a moment after its last change
    expect(menuRows().items.map((row) => row.label)).toEqual(["Overview", "Our shop"]);
    const ask = async (label: string) => {
      await page.menu({ type: "contextMenu", token: label, blockId: "cloudflare-main", id: "dashboard:d9", ids: [] });
      await page.menu({ type: "menuItem", token: label, itemId: menus.get(label)!.find((item) => item.label === label)!.id! });
    };
    await ask("Rename");
    await page.type(field("Dashboard name"), "Shop");
    await page.press("Rename");
    await page.settle(80);
    expect(menuRows().items[1].label).toBe("Shop");
    await ask("Delete");
    await page.press("Delete", document.querySelector(".comp-cloudflare-confirm-modal")!);
    await page.settle(80);
    expect(page.last("deleteDashboard")).toEqual({ dashboardId: "d9" });
    expect(menuRows().items).toHaveLength(1);
  });
});

describe("what page and backend both know", () => {
  const listed = JSON.parse(readFileSync("backend/src/metrics.json", "utf8")) as Array<{ id: string; title: string; section: string }>;
  it("is the same: the metrics, their names and sections", () => {
    expect(Object.fromEntries(Object.entries(WIDGETS).map(([id, kind]) => [id, [kind.title, kind.section]]))).toEqual(Object.fromEntries(listed.map((one) => [one.id, [one.title, one.section]])));
  });
  it("is the same: the filter fields", () => {
    const source = readFileSync("backend/src/filter.rs", "utf8");
    expect(JSON.parse(/FIELDS: &\[&str\] = &(\[[^\]]*\])/.exec(source)![1])).toEqual([...FILTER_FIELDS]);
    for (const fields of Object.values(FIELDS_OF)) expect(readFileSync("backend/src/dashboards.rs", "utf8")).toContain(`&${JSON.stringify(fields).replaceAll(",", ", ")}`);
  });
});

it("writes numbers short, compares them, and puts filters together", () => {
  expect([999, 12_345, 2_300_000, 4e9].map(short)).toEqual(["999", "12K", "2.3M", "4.0B"]);
  expect([change(5, 0, 7), change(5, undefined, 7), change(5, 5, 7)]).toEqual(["", "", "0% vs the 7 days before"]);
  expect(together({ websites: ["a"], workers: ["w"] }, { websites: ["b"], paths: [] }, FIELDS_OF.websites)).toEqual({ websites: ["b"] });
  expect(inWords({ paths: ["/x"], websites: ["a", "b"] })).toBe("a, b, /x");
});
