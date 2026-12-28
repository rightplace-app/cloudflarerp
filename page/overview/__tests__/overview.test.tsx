// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import CloudflareCorePage from "../../components/CloudflareCorePage.js";
import { openPage, type Answers } from "../../shared/cloudflare/pages/__tests__/harness.js";
import { change, short } from "../widgets.js";

let page: Awaited<ReturnType<typeof openPage>>;
afterEach(() => page?.close());
beforeAll(() => { for (const side of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"]) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 900 }); });

const days = ["2026-12-27", "2026-12-28"];
const usage: Record<string, unknown> = {
  websites: {
    websites: 2, requests: 1500, failed: 300, visitors: 40, before: { requests: 1000, visitors: 50 },
    days: days.map((date) => ({ date, requests: 750, sites: { "shop.test": 500, "blog.test": 250 } })),
    sites: [{ name: "shop.test", requests: 1000, visitors: 30, bytes: 2_000_000, failed: 300, mostly: 521 }, { name: "blog.test", requests: 500, visitors: 10, bytes: 1000, failed: 1, mostly: 500 }],
  },
  workers: { requests: 20000, errors: 3, before: { requests: 20000 }, days: days.map((date) => ({ date, requests: 10000, errors: 1 })), workers: [{ name: "api", requests: 20000, errors: 3, cpuMs: 4.595 }] },
  r2: { bytes: 5e9, count: 1, buckets: [{ name: "media", bytes: 5e9, files: 3 }], before: { bytes: 0 } },
  d1: { days: days.map((date) => ({ date, rowsRead: 5e6, rowsWritten: 10 })) },
  durableObjects: { days: days.map((date) => ({ date, requests: 9, errors: 2 })) },
};
const answers: Answers = {
  getConfig: () => ({ accounts: [{ id: "a1", name: "Acme" }], defaultAccountId: "a1", capabilities: {} }),
  checkConnection: () => ({ status: "connected" }),
  getUsage: ({ section }) => usage[section as string],
};
const open = async (more: Answers = {}, kept: Record<string, string> = {}) => {
  page = await openPage(CloudflareCorePage as never, "cloudflare-core", { ...answers, ...more }, kept);
  await page.settle(40);
};
const card = (title: string) => {
  const found = page.container.querySelector<HTMLElement>(`[data-rp-type="cloudflare.dashboard-metric"][data-rp-label="${title}"]`);
  if (!found) throw new Error(`no widget ${title}`);
  return found;
};
const asked = () => page.calls.filter((c) => c.method === "getUsage").map((c) => c.params);

describe("Overview", () => {
  it("shows the account's numbers, each section read once", async () => {
    await open();
    expect(card("Website requests").textContent).toContain("1,500");
    expect(card("Website requests").textContent).toContain("▲ 50% vs the 14 days before");
    expect(card("Visitors a day").textContent).toContain("▼ 20%");
    expect(card("Failed requests (5xx)").textContent).toContain("20.0% of all requests");
    expect(card("Worker requests").textContent).toContain("20K");
    expect(card("Busiest Workers").textContent).toContain("4.6 ms");
    // Only the one above one percent, with the reason in words.
    expect(card("Websites that fail").textContent).toContain("shop.test30%Server refuses (521)");
    expect(card("Websites that fail").textContent).not.toContain("blog.test");
    expect(asked().map((p) => p.section).sort()).toEqual(["d1", "durableObjects", "r2", "websites", "workers"]);
    expect(asked().every((p) => p.days === 14)).toBe(true);
  });

  it("reads again for Refresh, and keeps what is there meanwhile", async () => {
    await open();
    await page.press("Refresh");
    expect(asked()).toHaveLength(10);
    expect(card("Website requests").textContent).toContain("1,500");
  });

  it("says what is missing when the connection may not read statistics, and measures the buckets itself", async () => {
    await open({
      getUsage: ({ section }) => (section === "r2" ? { bytes: 5e9 } : { missing: true }),
      "@rightplace/cloudflare-storage.listBuckets": () => [{ name: "small" }, { name: "big" }],
      "@rightplace/cloudflare-storage.listBucketFacts": ({ buckets }) => (buckets as string[]).map((bucket) => ({ bucket, bytes: bucket === "big" ? 4e9 : 1e9 })),
    });
    expect(page.container.textContent).toContain("needs Account Analytics (Read) and Zone Analytics (Read)");
    expect(card("Website requests").textContent).toContain("No permission to read this");
    expect(card("Stored in R2").textContent).toContain("GB");
    expect(page.last("@rightplace/cloudflare-storage.listBucketFacts")).toEqual({ buckets: ["small", "big"] });
  });

  it("shows a failure in its own widgets only", async () => {
    await open({ getUsage: ({ section }) => { if (section === "d1") throw new Error("Cloudflare is slow"); return usage[section as string]; } });
    expect(card("D1 rows read").textContent).toContain("Cloudflare is slow");
    expect(card("Website requests").textContent).toContain("1,500");
  });

  it("keeps what the person arranged, and shows it the next time", async () => {
    const kept: Record<string, string> = {};
    await open({}, kept);
    await page.press("Edit");
    await page.press("Add metric");
    await page.press("D1 rows written", document.querySelector(".comp-cloudflare-overview__chooser")!);
    await page.press("Done");
    expect(card("D1 rows written")).toBeTruthy();
    await page.close();
    await open({}, kept);
    expect(card("D1 rows written")).toBeTruthy();
  });

  it("asks for an account before anything else when none is chosen", async () => {
    await open({ getConfig: () => ({ accounts: [], accountsError: "no", capabilities: {} }) });
    expect(page.container.textContent).toContain("Active account");
    expect(asked()).toEqual([]);
  });
});

it("writes numbers short and compares them", () => {
  expect([999, 12_345, 2_300_000, 4e9].map(short)).toEqual(["999", "12K", "2.3M", "4.0B"]);
  expect([change(5, 0, 7), change(5, undefined, 7), change(5, 5, 7)]).toEqual(["", "", "0% vs the 7 days before"]);
});
