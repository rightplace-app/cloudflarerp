// @vitest-environment jsdom
import { createElement, type ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import CloudflareCorePage from "../../components/CloudflareCorePage.js";
import { CloudflareFrame } from "../../shared/cloudflare/components/CloudflareFrame.js";
import { CapabilityGate } from "../../shared/cloudflare/components/CapabilityGate.js";
import { openPage, type Answers } from "../../shared/cloudflare/pages/__tests__/harness.js";
import type { CloudflareResourceConfig } from "../../shared/cloudflare/lib/types.js";

let page: Awaited<ReturnType<typeof openPage>>;
afterEach(() => page?.close());
beforeAll(() => { for (const side of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"]) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 900 }); });

const all = ["zones", "dns", "workers", "pages", "queues", "r2", "d1", "kv", "hyperdrive", "tunnels", "access", "account"];
const can = (...not: string[]) => Object.fromEntries(all.map((area) => [area, not.includes(area) ? "disabled" : "enabled"])) as CloudflareResourceConfig["capabilities"];

interface Now { connection: { now: Record<string, unknown> | null; heard: Set<() => void> } }
/** As RightPlace does it: the connection's revision rises, and the page hears of it. */
const changed = (now: Now["connection"], next: Record<string, unknown> | null) => { now.now = next && { ...now.now, ...next }; now.heard.forEach((heard) => heard()); return { changed: true }; };

function world(config: Partial<CloudflareResourceConfig> = {}, more: Answers = {}) {
  const kept: CloudflareResourceConfig = { accounts: [{ id: "a1", name: "Acme" }], defaultAccountId: "a1", authMode: "oauth", capabilities: can("hyperdrive", "access"), ...config };
  const answers: Answers = {
    getConfig: () => structuredClone(kept),
    checkConnection: () => ({ status: "connected" }),
    getUsage: () => ({}),
    getDashboards: () => ({ dashboards: [{ id: "main", name: "Overview", days: 7, filter: {}, rows: [] }] }),
    setAccount: ({ accountId }) => { kept.defaultAccountId = accountId as string; return {}; },
    scanCapabilities: () => { kept.capabilitiesScannedAt = "2026-12-30T16:00:00Z"; return {}; },
    ...more,
  };
  return { kept, answers };
}
const Overview = ({ ctx }: { ctx: AppletCtx }) => createElement(CloudflareFrame, { ctx, slug: "cloudflare-core", children: createElement(CloudflareCorePage, { ctx }) });
const Settings = ({ ctx }: { ctx: AppletCtx }) => createElement(CloudflareCorePage, { ctx, settings: true });
const Tunnels = ({ ctx }: { ctx: AppletCtx }) => createElement(CloudflareFrame, { ctx, slug: "cloudflare-tunnels", children: createElement(CapabilityGate, { ctx, area: "tunnels", label: "Tunnels", children: "the tunnels" }) });
const open = async (answers: Answers, Page: ComponentType<{ ctx: AppletCtx }> = Overview, slug = "cloudflare-core") => { page = await openPage(Page, slug, answers); await page.settle(80); };
const bar = () => page.container.querySelector<HTMLElement>(".comp-cloudflare-overview__toolbar")!;
const modal = () => document.querySelector<HTMLElement>(".comp-cloudflare-account-modal");
const note = () => document.querySelector(".comp-cloudflare-account__note")?.textContent ?? null;

describe("the account in the Overview's bar", () => {
  it("names the account, and opens Manage account with one click", async () => {
    await open(world().answers);
    expect(bar().textContent).toBe("OverviewAcmeManage accountLast 7 days");
    expect(modal()).toBeNull();
    await page.press("Manage account", bar());
    expect(modal()!.textContent).toContain("Acme");
    expect(modal()!.textContent).toContain("Connected");
    expect(note()).toContain("2 areas need permission: Hyperdrive, Zero Trust Access.");
    expect([...modal()!.querySelectorAll("li")].filter((li) => li.textContent!.includes("No permission"))).toHaveLength(2);
    expect(modal()!.querySelectorAll("li")).toHaveLength(12);
  });

  it("is a choice when there are several accounts, and shows the chosen one", async () => {
    const { kept, answers } = world({ accounts: [{ id: "a1", name: "Acme" }, { id: "a2", name: "Beta" }] });
    await open(answers);
    const select = bar().querySelector<HTMLElement>('[aria-label="Account"]')!;
    expect(select.textContent).toBe("Acme");
    await page.click(select);
    await page.click([...document.querySelectorAll('[role="option"]')].find((one) => one.textContent === "Beta"));
    await page.settle(80);
    expect(page.last("setAccount")).toEqual({ accountId: "a2" });
    expect(page.names()).toContain("scanCapabilities");
    expect(kept.defaultAccountId).toBe("a2");
    expect(bar().querySelector('[aria-label="Account"]')!.textContent).toBe("Beta");
  });

  it("says why an account could not be chosen, without the window open", async () => {
    const { answers } = world({ accounts: [{ id: "a1", name: "Acme" }, { id: "a2", name: "Beta" }] }, { setAccount: () => { throw new Error("Cloudflare is slow"); } });
    await open(answers);
    await page.click(bar().querySelector('[aria-label="Account"]'));
    await page.click([...document.querySelectorAll('[role="option"]')].find((one) => one.textContent === "Beta"));
    expect(page.container.querySelector('[role="alert"]')!.textContent).toContain("Cloudflare is slow");
    expect(bar().querySelector('[aria-label="Account"]')!.textContent).toBe("Acme");
  });
});

describe("Manage account", () => {
  it("signs in again from the note, and stays open with what the new sign-in may open", async () => {
    const { kept, answers } = world({}, { connect: ({ connection }) => { kept.capabilities = can(); return changed(connection as Now["connection"], { revision: 2 }); } });
    await open(answers);
    await page.press("Manage account", bar());
    const checks = page.names().filter((name) => name === "checkConnection").length;
    await page.press("Sign in again", modal()!);
    await page.settle(120);
    expect(page.connection.asked).toEqual([{ method: "oauth" }]);
    expect(page.names().filter((name) => name === "checkConnection").length).toBe(checks + 1);
    expect(modal()).not.toBeNull();
    expect(note()).toBeNull();
    expect(modal()!.textContent).not.toContain("No permission");
  });

  it("changes nothing when the sign-in is cancelled, and says why one failed", async () => {
    let fail = false;
    const { answers } = world({}, { connect: () => { if (fail) throw new Error("A cloud connection is changed after a click"); return { changed: false }; } });
    await open(answers);
    await page.press("Manage account", bar());
    const before = page.calls.length;
    await page.press("Sign in again", modal()!);
    expect(page.calls.length).toBe(before);
    expect(modal()!.querySelector('[role="alert"]')).toBeNull();
    fail = true;
    await page.press("Sign in again", modal()!);
    expect(modal()!.querySelector('[role="alert"]')!.textContent).toContain("after a click");
  });

  it("with an API token sends the person to the token, not to a sign-in", async () => {
    await open(world({ authMode: "api_token" }, { connect: () => ({ changed: false }) }).answers);
    await page.press("Manage account", bar());
    expect(note()).toContain("Add them to the API token at Cloudflare first.");
    expect([...modal()!.querySelectorAll("button")].filter((one) => one.textContent?.trim() === "Check again")).toHaveLength(1);
    expect(page.has("Sign in again", modal()!)).toBe(false);
    await page.press("Sign in with Cloudflare instead", modal()!);
    expect(page.connection.asked).toEqual([{ method: "oauth" }]);
  });

  it("shows the Settings in an older RightPlace", async () => {
    await open(world().answers);
    await page.press("Manage account", bar());
    await page.press("Use an API token instead", modal()!);
    expect(page.connection.asked).toEqual(["/settings/cloud-servers"]);
  });

  it("disconnects, and then offers to connect", async () => {
    await open(world({}, { disconnect: ({ connection }) => changed(connection as Now["connection"], null), connect: ({ connection }) => changed(connection as Now["connection"], { id: "new", revision: 1 }) }).answers);
    await page.press("Manage account", bar());
    await page.press("Disconnect", modal()!);
    await page.settle(80);
    expect(modal()).toBeNull();
    expect(page.container.textContent).toContain("Connect your Cloudflare account");
    await page.press("Connect Cloudflare");
    await page.settle(80);
    expect(page.connection.asked).toEqual([{ method: "oauth" }]);
    expect(bar().textContent).toContain("Acme");
    expect(modal()).toBeNull();
  });
});

describe("without a dashboard to show", () => {
  it("offers the sign-in when Cloudflare does not accept the connection any more", async () => {
    await open(world({}, { checkConnection: () => ({ status: "auth_expired" }), connect: () => ({ changed: false }) }).answers);
    expect(note()).toContain("Cloudflare no longer accepts this connection.");
    await page.press("Sign in again");
    expect(page.connection.asked).toEqual([{ method: "oauth" }]);
  });

  it("takes an account's id when the connection may not list accounts", async () => {
    const { answers } = world({ accounts: [], defaultAccountId: undefined, accountsError: "no" });
    await open(answers);
    await page.type(document.querySelector('input[aria-label="Account ID"]'), " a9 ");
    await page.press("Use account");
    expect(page.last("setAccount")).toEqual({ accountId: "a9" });
  });

  it("is the same account in the settings, read again after a change", async () => {
    const { kept, answers } = world({}, { connect: () => { kept.capabilities = can(); return { changed: true }; } });
    await open(answers, Settings);
    expect(note()).toContain("2 areas need permission");
    await page.press("Sign in again");
    await page.settle(40);
    expect(note()).toBeNull();
  });
});

describe("a module page without permission", () => {
  it("signs in there, has the connection checked, and shows the page", async () => {
    let state = "disabled";
    await open({
      getCapabilities: () => ({ capabilities: { tunnels: state } }),
      "@rightplace/cloudflare-core.checkConnection": () => { state = "enabled"; return { status: "connected" }; },
      connect: ({ connection }) => changed(connection as Now["connection"], { revision: 2 }),
    }, Tunnels, "cloudflare-tunnels");
    expect(page.container.textContent).toContain("No permission for Tunnels");
    await page.press("Sign in again");
    await page.settle(80);
    expect(page.connection.asked).toEqual([{ method: "oauth" }]);
    expect(page.container.textContent).toContain("the tunnels");
  });
});
