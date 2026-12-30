// @vitest-environment jsdom
import Deletion from "../../../../components/DeletionSettings.js";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import SecurityPage from "../SecurityPage.js";
import StoragePage from "../StoragePage.js";
import TunnelsPage from "../TunnelsPage.js";
import WorkersPage from "../WorkersPage.js";
import { openPage, type Answers } from "./harness.js";
import type { AppletCtx, SidebarItem } from "@rightplace/applet-sdk/v2";
import { CloudflareFrame } from "../../components/CloudflareFrame.js";
import { STORAGE_BLOCK } from "../../lib/cloudflare-host-sidebar.js";

// The D1 editor is another package; only that it opens on the chosen database is checked here.
vi.mock("@rightplace/db-table", () => ({
  createSqliteRunnerAdapter: (options: { displayName: string }) => options,
  DbTable: ({ adapter }: { adapter: { displayName: string } }) => <div className="d1-editor">{adapter.displayName}</div>,
}));

let page: Awaited<ReturnType<typeof openPage>>;
afterEach(() => page.close());
const modal = () => document.querySelector(".comp-cloudflare-confirm-modal")!;
const confirm = () => page.press("Delete", modal());
/** For a whole bucket or database: the button waits for its name. */
const confirmByName = async (name: string) => {
  await page.type(modal().querySelector("input"), name.slice(1));
  await expect(confirm()).rejects.toThrow("disabled");
  await page.type(modal().querySelector("input"), name);
  await confirm();
};
/** The file table draws only the rows that fit its height, which jsdom does not know. */
beforeAll(() => { for (const side of ["offsetHeight", "offsetWidth"]) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 800 }); });
const fileIds = () => [...page.container.querySelectorAll<HTMLElement>(".comp-file-table [data-rp-id]")].map((row) => row.dataset.rpId);
/** The folder sidebar inside a bucket's page. */
const treeRow = (name: string) => [...page.container.querySelectorAll<HTMLElement>(".comp-file-navigator .comp-tree-node__row")].find((row) => row.textContent?.trim() === name);
const treeRows = () => [...page.container.querySelectorAll<HTMLElement>(".comp-file-navigator .comp-tree-node__row")].map((row) => row.textContent?.trim());
const inputs = () => [...page.drawer()!.querySelectorAll<HTMLInputElement>("input, textarea")];

/** The Storage page as it is mounted: its lists are chosen in the left sidebar. */
const Storage = ({ ctx }: { ctx: AppletCtx }) => <CloudflareFrame ctx={ctx} slug="cloudflare-storage"><StoragePage ctx={ctx} /></CloudflareFrame>;
const choose = (id: string) => page.menu({ type: "select", blockId: STORAGE_BLOCK, id, ids: [id], modified: false });

/** Name-only creation: the button, the form, and the call it makes. */
async function create(button: string, name: string) {
  await page.press(button);
  await page.type(inputs()[0], ` ${name} `);
  await page.press("Create", page.drawer()!);
}

describe("Tunnels", () => {
  const config = { ingress: [{ hostname: "app.example.com", service: "http://localhost:3000", originRequest: { noTLSVerify: true } }, { service: "http_status:404" }], "warp-routing": { enabled: true } };
  const answers = (): Answers => ({
    syncTunnels: () => ({ count: 2 }),
    listTunnels: () => [{ id: "t1", name: "office", status: "healthy", created_at: "2026-10-01T00:00:00Z" }, { id: "t2", name: "lab" }],
    getTunnel: ({ tunnelId }) => ({ id: tunnelId, name: "office", status: "healthy", connections: [{ id: "c1", colo_name: "ICN", origin_ip: "203.0.113.9", opened_at: "2026-10-01T00:00:00Z" }] }),
    getTunnelConfig: ({ tunnelId }) => { if (tunnelId === "t2") throw new Error("config unreadable"); return { config }; },
    updateTunnelConfig: () => ({}),
    createTunnel: () => ({}),
    deleteTunnel: () => ({}),
  });

  it("shows connectors, and saves the rules with everything the config had", async () => {
    page = await openPage(TunnelsPage, "cloudflare-tunnels", answers());
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    expect(page.drawer()!.querySelector('[data-rp-type="cloudflare.tunnel-connector"]')!.textContent).toContain("ICN");
    await page.type(inputs()[1], "http://localhost:4000");
    await page.press("Save config", page.drawer()!);
    expect(page.last("updateTunnelConfig")).toEqual({
      tunnelId: "t1",
      config: { ingress: [{ hostname: "app.example.com", service: "http://localhost:4000", originRequest: { noTLSVerify: true } }, { service: "http_status:404" }], "warp-routing": { enabled: true } },
    });
  });

  it("adds and removes rules, and asks before unsaved ones are left", async () => {
    page = await openPage(TunnelsPage, "cloudflare-tunnels", answers());
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    await page.press("Add rule", page.drawer()!);
    expect(inputs()).toHaveLength(5);
    await page.press("Save config", page.drawer()!);
    expect(page.last("updateTunnelConfig")).toEqual({ tunnelId: "t1", config }); // the empty rule is not sent
    expect(inputs()).toHaveLength(3);
    await page.press("Remove rule", page.drawer()!);
    await page.press("Close details");
    expect(document.body.textContent).toContain("changes that are not saved");
    await page.press("Discard");
    expect(page.drawer()).toBeNull();
  });

  it("says when the rules changed elsewhere during an edit, and Cancel shows them", async () => {
    let rules = config;
    page = await openPage(TunnelsPage, "cloudflare-tunnels", { ...answers(), getTunnelConfig: () => ({ config: rules }) });
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    await page.type(inputs()[1], "http://localhost:4000");
    await page.changedElsewhere();
    expect(page.drawer()!.textContent).not.toContain("changed elsewhere");
    rules = { ...config, ingress: [{ hostname: "new.example.com", service: "http://localhost:9" } as never, ...config.ingress] };
    await page.changedElsewhere();
    expect(page.drawer()!.textContent).toContain("changed elsewhere");
    expect(inputs()[1].value).toBe("http://localhost:4000");
    await page.press("Cancel", page.drawer()!);
    expect(inputs().map((i) => i.value)).toEqual(["new.example.com", "http://localhost:9", "app.example.com", "http://localhost:3000", "http_status:404"]);
  });

  it("does not take the page's own save for somebody else's change", async () => {
    let rules: object = config;
    page = await openPage(TunnelsPage, "cloudflare-tunnels", {
      ...answers(),
      getTunnelConfig: () => ({ config: rules, tunnel_id: "t1", version: 7 }),
      updateTunnelConfig: (p) => { rules = Object.fromEntries(Object.entries(p.config as object).reverse()); return {}; },
    });
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    await page.type(inputs()[1], "http://localhost:4000");
    await page.press("Save config", page.drawer()!);
    await page.type(inputs()[1], "http://localhost:5000");
    await page.changedElsewhere();
    expect(page.drawer()!.textContent).not.toContain("changed elsewhere");
    expect(inputs()[1].value).toBe("http://localhost:5000");
  });

  it("adds an address with its record, and replaces another record only after a yes", async () => {
    let there = true;
    page = await openPage(TunnelsPage, "cloudflare-tunnels", {
      ...answers(),
      saveTunnelAddress: ({ replaceDns }) => (there && !replaceDns ? { saved: false, inTheWay: ["A new.example.com → 192.0.2.1"], says: "" } : { saved: true, says: "new.example.com leads through tunnel office." }),
    });
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    await page.press("Add address", page.drawer()!);
    await page.type(page.drawer()!.querySelector('[aria-label="Public address"]'), " new.example.com ");
    await page.type(page.drawer()!.querySelector('[aria-label="App address"]'), "http://localhost:9");
    // The rules wait meanwhile, and the drawer is not left without asking.
    expect(page.drawer()!.querySelector<HTMLInputElement>('[aria-label="Service"]')!.disabled).toBe(true);
    await page.press("Save address", page.drawer()!);
    expect(page.last("saveTunnelAddress")).toEqual({ tunnelId: "t1", hostname: "new.example.com", service: "http://localhost:9" });
    expect(modal().textContent).toContain("192.0.2.1");
    await page.press("Replace", modal());
    expect(page.last("saveTunnelAddress")).toMatchObject({ replaceDns: true });
    expect(page.drawer()!.textContent).toContain("leads through tunnel office");
    expect(page.names().filter((name) => name === "getTunnelConfig").length).toBeGreaterThan(1);
    await page.press("Done", page.drawer()!);
    expect(inputs()[0].disabled).toBe(false);
  });

  it("tells why an address does not open", async () => {
    page = await openPage(TunnelsPage, "cloudflare-tunnels", { ...answers(), checkTunnelAddress: () => ({ ok: false, says: "app.example.com has no DNS record." }) });
    await page.press("Open", page.row("t1"));
    await page.settle(200);
    await page.press("Check app.example.com", page.drawer()!);
    expect(page.last("checkTunnelAddress")).toEqual({ hostname: "app.example.com" });
    expect(page.drawer()!.textContent).toContain("has no DNS record");
    // Not for a name that is not saved yet.
    await page.type(inputs()[0], "typed.example.com");
    expect(page.has("Check typed.example.com")).toBe(false);
  });

  it("offers no Save for a config that could not be read", async () => {
    page = await openPage(TunnelsPage, "cloudflare-tunnels", answers());
    await page.press("Open", page.row("t2"));
    await page.settle(200);
    expect(page.drawer()!.textContent).toContain("config unreadable");
    expect(page.has("Save config")).toBe(false);
  });

  it("creates, deletes and refreshes", async () => {
    page = await openPage(TunnelsPage, "cloudflare-tunnels", answers());
    await create("New tunnel", "branch");
    expect(page.last("createTunnel")).toEqual({ name: "branch" });
    await page.press("Delete", page.row("t2"));
    await confirm();
    expect(page.last("deleteTunnel")).toEqual({ tunnelId: "t2" });
    await page.press("Refresh");
    expect(page.names().slice(-2)).toEqual(["listTunnels", "listTunnels"]);
  });
});

describe("Workers", () => {
  const answers: Answers = {
    syncWorkers: () => ({}),
    listWorkers: () => [{ id: "edge", modified_on: "2026-10-01T00:00:00Z", usage_model: "standard" }],
    listWorkerFacts: ({ scriptNames }) => (scriptNames as string[]).map((script) => script === "cron" ? { script, error: "no access" }
      : { script, address: `${script}.me.workers.dev`, schedules: ["0 * * * *"], bindings: [{ type: "d1", name: "DB", target: "d-1" }, { type: "secret_text", name: "API_KEY", target: null }] }),
    listWorkerAddresses: () => [{ script: "edge", address: "api.example.com", kind: "domain" }],
    getWorker: () => ({ settings: { compatibility_date: "2026-01-01" } }),
    listWorkerSecrets: () => [{ name: "API_KEY" }],
    putWorkerSecret: () => ({}),
    deleteWorkerSecret: () => ({}),
    listPagesProjects: () => [{ id: "p1", name: "site", subdomain: "site.pages.dev", domains: ["site.pages.dev", "example.com"], created_on: "2026-10-01T00:00:00Z", latest_deployment: { id: "d", latest_stage: { status: "failure" }, deployment_trigger: { metadata: { commit_message: "Fix the menu\nmore" } } } }],
    listPagesDeployments: () => ({ result: [{ id: "abcdef123456", url: "https://abcdef.site.pages.dev" }] }),
    listQueues: () => [{ queue_id: "q1", queue_name: "mail", producers_total_count: 2 }],
    createQueue: () => ({}),
    deleteQueue: () => ({}),
  };

  it("shows a script's settings and manages its secrets", async () => {
    page = await openPage(WorkersPage, "cloudflare-workers", answers);
    await page.press("Open", page.row("edge"));
    await page.settle(200);
    expect(page.drawer()!.textContent).toContain("compatibility_date");
    await page.press("Add secret", page.drawer()!);
    const [name, value] = [...document.querySelectorAll(".comp-cloudflare-workers__secret-modal input")];
    await page.type(name, "TOKEN");
    await page.type(value, " keep spaces ");
    await page.press("Save", document.querySelector(".comp-cloudflare-workers__secret-modal")!);
    expect(page.last("putWorkerSecret")).toEqual({ scriptName: "edge", name: "TOKEN", text: " keep spaces " });
    await page.press("Delete secret API_KEY", page.drawer()!);
    await confirm();
    expect(page.last("deleteWorkerSecret")).toEqual({ scriptName: "edge", name: "API_KEY" });
    await page.press("Refresh");
    expect(page.names().filter((name) => name === "listWorkers")).toHaveLength(2);
  });

  it("tells that a secret was not deleted, even after another Worker was opened", async () => {
    let refuse!: (e: Error) => void;
    const slow = new Promise((_, reject) => { refuse = reject; });
    page = await openPage(WorkersPage, "cloudflare-workers", { ...answers, listWorkers: () => [{ id: "edge" }, { id: "cron" }], deleteWorkerSecret: () => slow });
    await page.press("Open", page.row("edge"));
    await page.settle(200);
    await page.press("Delete secret API_KEY", page.drawer()!);
    await confirm();
    await page.press("Open", page.row("cron"));
    refuse(new Error("Not allowed"));
    await page.settle(20);
    expect(page.container.querySelector(".comp-cloudflare-error")!.textContent).toContain("Not allowed");
  });

  it("leads from a Pages project to its deployments", async () => {
    const Framed = ({ ctx }: { ctx: AppletCtx }) => <CloudflareFrame ctx={ctx} slug="cloudflare-workers"><WorkersPage ctx={ctx} /></CloudflareFrame>;
    page = await openPage(Framed, "cloudflare-workers", answers);
    expect(page.has("Pages", page.container)).toBe(false); // it is a menu of its own
    const toPages = () => page.menu({ type: "select", blockId: "cloudflare-modules", id: "cloudflare-pages", ids: ["cloudflare-pages"], modified: false });
    await toPages();
    expect(JSON.stringify(page.sidebar.model)).toContain('"selected":["cloudflare-pages"]');
    expect(page.sidebar.opened).toEqual([]);
    expect(page.row("p1").textContent).toContain("example.com");
    expect(page.row("p1").textContent).toContain("Failed");
    expect(page.row("p1").textContent).toContain("Fix the menu");
    await page.press("Deployments", page.row("p1"));
    expect(page.last("listPagesDeployments")).toEqual({ projectName: "site" });
    await page.press("Open", page.row("abcdef123456"));
    expect(page.drawer()!.textContent).toContain("https://abcdef.site.pages.dev");
    await toPages(); // asked for again: the list
    expect(page.rowIds()).toEqual(["p1"]);
    await page.menu({ type: "select", blockId: "cloudflare-modules", id: "cloudflare-workers", ids: ["cloudflare-workers"], modified: false });
    expect(page.rowIds()).toEqual(["edge"]);
  });

  it("says where each Worker is reached and what it is connected to, and which could not be read", async () => {
    page = await openPage(WorkersPage, "cloudflare-workers", { ...answers, listWorkers: () => [{ id: "edge" }, { id: "cron" }] });
    expect(page.last("listWorkerFacts")).toEqual({ scriptNames: ["edge", "cron"] });
    const text = page.row("edge").textContent!;
    for (const part of ["api.example.com, edge.me.workers.dev", "D1 DB", "0 * * * *"]) expect(text).toContain(part);
    expect(text).not.toContain("API_KEY");
    expect(page.row("cron").textContent).toContain("Not readable");
  });

  it("creates and deletes queues", async () => {
    page = await openPage(WorkersPage, "cloudflare-workers", answers);
    await page.press("Queues");
    await create("New queue", "jobs");
    expect(page.last("createQueue")).toEqual({ name: "jobs" });
    await page.press("Delete", page.row("q1"));
    await confirm();
    expect(page.last("deleteQueue")).toEqual({ queueId: "q1" });
  });
});

describe("Zero Trust", () => {
  const answers: Answers = {
    listAccessApps: () => [{ id: "a1", uid: "a1", name: "Admin", domain: "admin.example.com", session_duration: "24h" }],
    createAccessApp: () => ({}),
    deleteAccessApp: () => ({}),
    listAccessPolicies: () => [{ id: "p1", uid: "p1", name: "Team", decision: "allow", include: [{ email_domain: { domain: "example.com" } }], require: [{ geo: { country_code: "KR" } }] }],
    createAccessPolicy: () => ({}),
    updateAccessPolicy: () => ({}),
    deleteAccessPolicy: () => ({}),
    listServiceTokens: () => [{ id: "s1", name: "CI", client_id: "abc.access" }],
  };

  it("adds and deletes applications", async () => {
    page = await openPage(SecurityPage, "cloudflare-security", answers);
    await page.press("New app");
    await page.type(inputs()[0], "Portal");
    await page.type(inputs()[1], "portal.example.com");
    await page.press("Create", page.drawer()!);
    expect(page.last("createAccessApp")).toEqual({ app: { name: "Portal", domain: "portal.example.com" } });
    await page.press("Delete", page.row("a1"));
    await confirm();
    expect(page.last("deleteAccessApp")).toEqual({ appId: "a1" });
  });

  it("adds, edits and deletes the policies of an application", async () => {
    page = await openPage(SecurityPage, "cloudflare-security", answers);
    await page.press("Policies", page.row("a1"));
    await page.press("Open", page.row("p1"));
    expect(page.drawer()!.textContent).toContain("country_code");
    await page.press("Edit details", page.drawer()!);
    await page.type(inputs().at(-1), "[not json");
    await page.press("Save", page.drawer()!);
    expect(page.names()).not.toContain("updateAccessPolicy");
    expect(page.drawer()!.querySelector('[role="alert"]')).not.toBeNull();
    await page.type(inputs().at(-1), '[{"everyone":{}}]');
    await page.press("Save", page.drawer()!);
    expect(page.last("updateAccessPolicy")).toEqual({ appId: "a1", policyId: "p1", policy: { name: "Team", decision: "allow", include: [{ everyone: {} }] } });
    await page.press("New policy");
    await page.type(inputs()[0], "Guests");
    await page.press("Create", page.drawer()!);
    expect(page.last("createAccessPolicy")).toEqual({ appId: "a1", policy: { name: "Guests", decision: "allow", include: [{ email_domain: { domain: "example.com" } }] } });
    await page.press("Delete", page.row("p1"));
    await confirm();
    expect(page.last("deleteAccessPolicy")).toEqual({ appId: "a1", policyId: "p1" });
  });

  it("shows service tokens, which have nothing to change here", async () => {
    page = await openPage(SecurityPage, "cloudflare-security", answers);
    await page.press("Service Tokens");
    await page.press("Open", page.row("s1"));
    expect(page.drawer()!.textContent).toContain("abc.access");
    expect(page.has("Delete", page.container)).toBe(false);
  });
});

describe("Storage", () => {
  const answers: Answers = {
    listBucketFacts: ({ buckets }) => (buckets as string[]).map((bucket) => ({ bucket, bytes: 24860494416, files: 745, deletes: [{ prefix: "tmp/", days: 30 }], addresses: [{ url: "https://files.example.com", kind: "domain", ready: true }] })),
    listBuckets: () => [{ name: "media", creation_date: "2026-10-01T00:00:00Z" }],
    createBucket: () => ({}),
    deleteBucket: () => ({}),
    listObjects: ({ prefix }) => (prefix === "2026/"
      ? { objects: [{ key: "2026/", size: 0 }, { key: "2026/a b.png", size: 2048, contentType: "image/png" }], folders: [] }
      : { objects: [{ key: "logo.svg", size: 900, contentType: "image/svg+xml" }], folders: ["2026/"] }),
    listBucketAddresses: () => ({ addresses: [{ url: "https://pub-1.r2.dev", kind: "trial", ready: true }, { url: "https://files.example.com", kind: "domain", ready: true }] }),
    deleteObjects: ({ keys }) => ({ deleted: keys, failed: [] }),
    "@rightplace/cloudflare-core.prepareUploads": () => ({ files: [{ artifactId: "x1", name: "new.pdf", bytes: 5 }, { artifactId: "x2", name: "logo.svg", bytes: 6 }], refused: [{ name: "film.mov", message: "Larger than 100 MB" }] }),
    "@rightplace/cloudflare-core.uploadPrepared": () => ({}),
    "@rightplace/cloudflare-core.discardUploads": () => ({ ok: true }),
    listD1Databases: () => [{ uuid: "d1", name: "shop", num_tables: 4, file_size: 40960 }],
    createD1Database: () => ({}),
    deleteD1Database: () => ({}),
    listKvNamespaces: () => [{ id: "n1", title: "flags" }],
    createKvNamespace: () => ({}),
    deleteKvNamespace: () => ({}),
    listKvKeys: () => ({ keys: [{ name: "a" }, { name: "b", expiration: 1800000000 }] }),
    getKvValue: ({ key }) => { if (key === "b") throw new Error("value unreadable"); return { value: "one" }; },
    putKvValue: () => ({}),
    deleteKvKey: () => ({}),
    listHyperdriveConfigs: () => [{ id: "h1", name: "pg", origin: { host: "db.example.com", password: "do-not-show" } }],
    deleteHyperdriveConfig: () => ({}),
    "@rightplace/cloudflare-core.getDeletionSetting": () => ({ allowed: true }),
  };
  const open = async () => (page = await openPage(Storage, "cloudflare-storage", answers));

  it("shows how much each bucket holds, where it is read and what it deletes", async () => {
    let answer!: () => void;
    const slow = new Promise<void>((done) => { answer = done; });
    page = await openPage(Storage, "cloudflare-storage", { ...answers, listBucketFacts: async (params) => { await slow; return answers.listBucketFacts(params); } });
    expect(page.row("media").querySelector('[aria-label="Loading"]')).not.toBeNull(); // the list does not wait
    answer();
    await page.settle(20);
    for (const part of ["23 GB", "745", "files.example.com", "tmp/ after 30 days"]) expect(page.row("media").textContent).toContain(part);
  });

  it("creates and deletes in each section with the calls it made before", async () => {
    await open();
    await create("New bucket", "logs");
    expect(page.last("createBucket")).toEqual({ name: "logs" });
    await page.press("Delete", page.row("media"));
    await confirmByName("media");
    expect(page.last("deleteBucket")).toEqual({ name: "media" });
    await choose("d1");
    await create("New database", "crm");
    expect(page.last("createD1Database")).toEqual({ name: "crm" });
    await page.press("Delete", page.row("d1"));
    await confirmByName("shop");
    expect(page.last("deleteD1Database")).toEqual({ databaseId: "d1", name: "shop" });
    await choose("kv");
    await create("New namespace", "cache");
    expect(page.last("createKvNamespace")).toEqual({ title: "cache" });
    await page.press("Delete", page.row("n1"));
    await confirmByName("flags");
    expect(page.last("deleteKvNamespace")).toEqual({ namespaceId: "n1", name: "flags" });
    await choose("hyperdrive");
    await page.press("Open", page.row("h1"));
    expect(page.drawer()!.textContent).toContain("db.example.com");
    expect(page.container.textContent).not.toContain("do-not-show");
    await page.press("Delete", page.row("h1"));
    await confirmByName("pg");
    expect(page.last("deleteHyperdriveConfig")).toEqual({ configId: "h1", name: "pg" });
  });

  it("deletes no bucket or database while the settings do not allow it", async () => {
    page = await openPage(Storage, "cloudflare-storage", { ...answers, "@rightplace/cloudflare-core.getDeletionSetting": () => ({ allowed: false }) });
    await page.press("Delete", page.row("media"));
    expect(modal().textContent).toContain("under Deletion");
    expect(modal().querySelector("input")).toBeNull();
    expect(page.has("Delete", modal())).toBe(false);
    await page.press("Close", modal());
    expect(page.names()).not.toContain("deleteBucket");
  });

  it("opens the table editor of a D1 database and comes back", async () => {
    await open();
    await choose("d1");
    await page.press("Tables", page.row("d1"));
    expect(page.container.querySelector(".d1-editor")!.textContent).toBe("D1: shop");
    await page.press("Databases");
    expect(page.rowIds()).toEqual(["d1"]);
  });

  it("reads, saves and deletes KV values, and saves none it has not read", async () => {
    await open();
    await choose("kv");
    await page.press("Keys", page.row("n1"));
    expect(page.last("listKvKeys")).toEqual({ namespaceId: "n1" });
    await page.press("Open", page.row("a"));
    expect(page.has("Save value")).toBe(false);
    await page.settle(200);
    await page.type(inputs()[0], "two");
    await page.press("Save value", page.drawer()!);
    expect(page.last("putKvValue")).toEqual({ namespaceId: "n1", key: "a", value: "two" });
    await page.press("Open", page.row("b"));
    await page.settle(200);
    expect(page.drawer()!.textContent).toContain("value unreadable");
    expect(page.has("Save value")).toBe(false);
    await page.press("Delete", page.row("b"));
    await confirm();
    expect(page.last("deleteKvKey")).toEqual({ namespaceId: "n1", key: "b" });
  });

  it("a drawer left while it saves is left when that is done, and stays when it is refused", async () => {
    let answer = { finish: () => {}, refuse: (_: Error) => {} };
    page = await openPage(Storage, "cloudflare-storage", { ...answers, createBucket: () => new Promise((finish, refuse) => { answer = { finish: () => finish({}), refuse }; }) });
    await page.press("New bucket");
    await page.type(inputs()[0], "logs");
    await page.press("Create", page.drawer()!);
    await page.press("Open", page.row("media"));
    expect(page.title()).toBe("New R2 bucket");
    answer.refuse(new Error("Refused by Cloudflare"));
    await page.settle(20);
    expect(page.title()).toBe("New R2 bucket");
    expect(page.drawer()!.textContent).toContain("Refused by Cloudflare");
    expect(inputs()[0].value).toBe("logs");
    await page.press("Create", page.drawer()!);
    await page.press("Open", page.row("media"));
    answer.finish();
    await page.settle(50);
    expect(page.title()).toBe("media");
  });

  it("a slow list shows the first answer after a save, not the last begun", async () => {
    const waiting: Array<() => void> = [];
    let slow = false, names = ["media"];
    page = await openPage(Storage, "cloudflare-storage", {
      ...answers, createBucket: () => { slow = true; names = ["media", "logs"]; return {}; },
      listBuckets: async () => { if (slow) await new Promise<void>((done) => waiting.push(done)); return names.map((name) => ({ name })); },
    });
    await create("New bucket", "logs");
    await page.changedElsewhere(); // the page's own save, told by RightPlace: a second read begins
    expect(waiting).toHaveLength(2);
    waiting[0]();
    await page.settle(20);
    expect(page.rowIds()).toEqual(["media", "logs"]);
    waiting[1]();
    await page.settle(20);
  });

  it("a delete begun in one namespace does not touch the one opened after it", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    page = await openPage(Storage, "cloudflare-storage", {
      ...answers,
      listKvNamespaces: () => [{ id: "n1", title: "flags" }, { id: "n2", title: "cache" }],
      listKvKeys: ({ namespaceId }) => ({ keys: [{ name: "a" }, { name: namespaceId === "n1" ? "one" : "two" }] }),
      deleteKvKey: () => slow.then(() => ({})),
    });
    await choose("kv");
    await page.press("Keys", page.row("n1"));
    await page.press("Open", page.row("a"));
    await page.press("Delete", page.row("a"));
    await confirm();
    await page.press("Namespaces");
    await page.press("Keys", page.row("n2"));
    await page.press("Open", page.row("a"));
    await page.settle(200);
    await page.type(inputs()[0], "typed in the second");
    finish();
    await page.settle(50);
    expect(page.rowIds()).toEqual(["a", "two"]);
    expect(inputs()[0].value).toBe("typed in the second");
    await page.click(page.row("two").querySelector("td"));
    expect(inputs()[0].value).toBe("typed in the second");
  });

  const storageMenu = () => {
    const section = page.sidebar.model!.body.find((block) => block.type === "section")!;
    return (section as { label: string; content: { selected?: string[]; expanded?: string[]; items: SidebarItem[] } });
  };
  const expand = (...expanded: string[]) => page.menu({ type: "expand", blockId: STORAGE_BLOCK, expanded });

  it("is a Storage group of four menus in the sidebar, each with its whole list", async () => {
    await open();
    await page.settle(80);
    expect(storageMenu().label).toBe("Storage");
    expect(storageMenu().content.items.map((row) => [row.label, row.kind ?? "leaf"])).toEqual([["R2", "group"], ["D1", "group"], ["KV", "leaf"], ["Hyperdrive", "group"]]);
    expect(storageMenu().content.selected).toEqual(["r2"]);
    await choose("d1");
    expect(page.rowIds()).toEqual(["d1"]);
    expect(storageMenu().content.selected).toEqual(["d1"]);
    expect(page.sidebar.opened).toEqual([]); // the same page, no other tab
  });

  it("opens a bucket's files and a database's tables from the sidebar", async () => {
    await open();
    await page.settle(80);
    await expand("r2", "d1");
    expect(storageMenu().content.items.map((row) => row.children?.map((child) => child.label))).toEqual([["media"], ["shop"], undefined, undefined]);
    expect(storageMenu().content.items.slice(0, 2).map((row) => row.children?.[0].icon)).toEqual(["Folder", storageMenu().content.items[1].icon]);
    await choose("r2:media");
    expect(fileIds()).toEqual(["2026/", "logo.svg"]);
    expect(storageMenu().content.selected).toEqual(["r2:media"]);
    // The menu ends at the bucket: its folders are in the page's own sidebar.
    expect(storageMenu().content.items[0].children?.[0]).toEqual({ id: "r2:media", label: "media", icon: "Folder" });
    expect(treeRows()).toEqual(["media", "2026"]);
    await choose("d1:d1");
    expect(page.container.querySelector(".d1-editor")!.textContent).toBe("D1: shop");
    expect(storageMenu().content.selected).toEqual(["d1:d1"]);
    await choose("r2"); // the parent: the whole list, no drawer
    expect(page.rowIds()).toEqual(["media"]);
    expect(page.drawer()).toBeNull();
  });

  it("shows a list that could not be read, and asks before unsaved text is left", async () => {
    page = await openPage(Storage, "cloudflare-storage", { ...answers, listBuckets: () => [{ name: "media" }, { name: "logs" }], listHyperdriveConfigs: () => { throw new Error("Authentication error"); } });
    await expand("r2", "hyperdrive");
    expect(storageMenu().content.items[3].children?.map((child) => child.label)).toEqual(["Could not be read"]);
    await page.press("New bucket");
    await page.type(inputs()[0], "half");
    await choose("d1");
    expect(document.body.textContent).toContain("changes that are not saved");
    await page.press("Discard");
    expect(page.rowIds()).toEqual(["d1"]);
  });

  it("starts where another page's menu sent it", async () => {
    const sent = { storageMenu: { expanded: ["d1", "nonsense"], children: { d1: [{ id: "d1", label: "shop" }] } }, place: { section: "d1", item: "d1", label: "shop" } };
    page = await openPage(Storage, "cloudflare-storage", answers, {}, "R1", sent);
    await page.settle(80);
    expect(page.container.querySelector(".d1-editor")!.textContent).toBe("D1: shop");
    expect(storageMenu().content.expanded).toEqual(["d1"]);
    expect(page.sidebar.model!.carry).toMatchObject({ place: sent.place });
  });

  it("is in the menu of the other modules too, and opens Storage at the chosen place", async () => {
    const Dns = ({ ctx }: { ctx: AppletCtx }) => <CloudflareFrame ctx={ctx} slug="cloudflare-dns"><p>zones</p></CloudflareFrame>;
    page = await openPage(Dns, "cloudflare-dns", { "@rightplace/cloudflare-storage.listBuckets": answers.listBuckets });
    await expand("r2");
    expect(storageMenu().content.items[0].children?.map((child) => child.label)).toEqual(["media"]);
    expect(storageMenu().content.selected).toEqual([]);
    await choose("d1"); // its items show there, although it was closed here
    expect(page.sidebar.opened.pop()).toMatchObject({ seed: { storageMenu: { expanded: ["r2", "d1"] }, place: { section: "d1" } } });
    await choose("r2:media");
    expect(page.sidebar.opened).toEqual([{
      resourceId: "R1", tabPath: "/tab/applet/@rightplace/cloudflare-storage/R1",
      seed: { storageMenu: { expanded: ["r2"], children: { r2: [{ id: "media", label: "media" }] } }, place: { section: "r2", item: "media", label: "media" } },
    }]);
  });

  describe("the files of a bucket", () => {
    const openFiles = async (more: Answers = {}) => {
      page = await openPage(Storage, "cloudflare-storage", { ...answers, ...more });
      await page.press("Files", page.row("media"));
      await page.settle(200);
    };

    const act2 = async (id: string, type: "dblclick" | "contextmenu", scope = ".comp-file-table [data-rp-id=\"" + id + "\"]") => {
      await act(async () => { page.container.querySelector(scope)!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });
      await page.settle(20);
    };
    const pick = async (label: string) => page.click([...document.querySelectorAll<HTMLElement>(".comp-context-menu button, .comp-context-menu [role=menuitem], [class*=context-menu] button")].find((item) => item.textContent?.trim().startsWith(label)));

    it("goes into a folder and back, copies a file's address, and deletes it after asking", async () => {
      const copied: string[] = [];
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
      await openFiles();
      expect(fileIds()).toEqual(["2026/", "logo.svg"]);
      await act2("2026/", "dblclick");
      expect(page.last("listObjects")).toEqual({ bucket: "media", prefix: "2026/" });
      expect(fileIds()).toEqual(["2026/a b.png"]); // not the empty object that stands for the folder
      await act2("2026/a b.png", "contextmenu");
      await pick("Copy public address");
      expect(copied).toEqual(["https://files.example.com/2026/a%20b.png"]);
      await act2("2026/a b.png", "dblclick");
      expect(page.container.textContent).toContain("Extension");
      await act2("2026/a b.png", "contextmenu");
      await pick("Delete");
      await confirm();
      expect(page.last("deleteObjects")).toEqual({ bucket: "media", keys: ["2026/a b.png"] });
      await page.press("root");
      expect(fileIds()).toEqual(["2026/", "logo.svg"]);
    });

    it("leads through folders in its own sidebar, and leaves a folder that is deleted there", async () => {
      let there = true;
      await openFiles({ listObjects: ({ prefix }) => ({
        objects: prefix === "2026/12/" && there ? [{ key: "2026/12/a.txt", size: 1 }] : [],
        folders: !there ? [] : prefix === "2026/" ? ["2026/12/"] : prefix ? [] : ["2026/"],
      }), deleteObjects: ({ keys }) => { there = false; return { deleted: keys, failed: [] }; } });
      expect(treeRows()).toEqual(["media", "2026"]);
      await page.click(treeRow("2026"));
      expect(fileIds()).toEqual(["2026/12/"]);
      await act2("2026/12/", "dblclick"); // the table and the tree go together
      expect(fileIds()).toEqual(["2026/12/a.txt"]);
      expect(treeRows()).toEqual(["media", "2026", "12"]);
      await act(async () => { treeRow("2026")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      await page.settle(20);
      await pick("Delete");
      await confirm();
      expect(page.last("deleteObjects")).toEqual({ bucket: "media", keys: ["2026/12/a.txt"] });
      expect(page.last("listObjects")).toEqual({ bucket: "media" });
      expect(fileIds()).toEqual([]);
      expect(treeRows()).toEqual(["media"]);
    });

    it("deletes a folder with all that is in it, and says how much that is", async () => {
      await openFiles();
      await act2("2026/", "contextmenu");
      await pick("Delete");
      expect(document.querySelector(".comp-cloudflare-confirm-modal")!.textContent).toContain("Delete the folder 2026/ and the 2 files in it from media?");
      expect(page.names()).not.toContain("deleteObjects");
      await confirm();
      expect(page.last("deleteObjects")).toEqual({ bucket: "media", keys: ["2026/", "2026/a b.png"] });
    });

    it("makes a folder that lasts with its first file, and goes with its last", async () => {
      let inside = 0;
      await openFiles({ listObjects: ({ prefix }) => (prefix ? { objects: inside ? [{ key: "photos/a.txt", size: 1 }] : [], folders: [] } : { objects: [], folders: inside ? ["2026/", "photos/"] : ["2026/"] }),
        "@rightplace/cloudflare-core.uploadPrepared": () => { inside = 1; return {}; }, deleteObjects: ({ keys }) => { inside = 0; return { deleted: keys, failed: [] }; }, "@rightplace/cloudflare-core.prepareUploads": () => ({ files: [{ artifactId: "x", name: "a.txt", bytes: 1 }], refused: [] }) });
      await page.press("New folder");
      const name = page.container.querySelector<HTMLInputElement>(".comp-file-table__body input, .comp-file-table tbody input, .comp-file-table [data-create] input") ?? [...page.container.querySelectorAll<HTMLInputElement>(".comp-file-table input")].find((input) => input.value === "New Folder")!;
      await page.type(name, "photos");
      await act(async () => { name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
      await page.settle(40);
      expect(page.container.textContent).toContain("Upload a file to keep this folder");
      expect(treeRows()).toEqual(["media", "2026", "photos"]);
      await page.press("Upload");
      expect(uploads().map((u) => u.key)).toEqual(["photos/a.txt"]);
      await page.press("root");
      expect(fileIds()).toEqual(["2026/", "photos/"]);
      await act2("photos/", "contextmenu");
      await pick("Delete");
      await confirm();
      expect(fileIds()).toEqual(["2026/"]);
      expect(treeRows()).toEqual(["media", "2026"]);
    });

    const uploads = () => page.calls.filter((c) => c.method === "@rightplace/cloudflare-core.uploadPrepared").map((c) => c.params);
    it("uploads dropped files one by one, asks before it replaces, and names what was refused", async () => {
      await openFiles();
      await page.drop("DROP", ["new.pdf", "logo.svg", "film.mov"]);
      expect(page.calls.find((c) => c.method === "@rightplace/cloudflare-core.prepareUploads")).toMatchObject({ params: { receiptId: "DROP" }, options: { fileSources: [{ kind: "native-drop", receiptId: "DROP" }] } });
      const ask = document.querySelector(".comp-cloudflare-r2-replace")!;
      expect(ask.querySelector("ul")!.textContent).toBe("logo.svg");
      expect(uploads()).toEqual([]);
      await page.press("Replace", ask);
      expect(uploads()).toEqual([
        { bucket: "media", key: "new.pdf", contentType: "application/pdf", artifactId: "x1", bytes: 5 },
        { bucket: "media", key: "logo.svg", contentType: "image/svg+xml", artifactId: "x2", bytes: 6 },
      ]);
      expect(page.container.textContent).toContain("2 files uploaded");
      expect(page.container.textContent).toContain("film.mov: Larger than 100 MB");
      expect(page.has("Copy 2 addresses")).toBe(true);
    });

    it("can leave out what is there, or let go of everything", async () => {
      await openFiles();
      await page.press("Upload");
      await page.press("Upload only the other 1");
      expect(uploads().map((u) => u.key)).toEqual(["new.pdf"]);
      expect(page.last("@rightplace/cloudflare-core.discardUploads")).toEqual({ artifactIds: ["x2"] });
      await page.press("Upload");
      await page.press("Cancel", document.querySelector(".comp-cloudflare-r2-replace")!);
      expect(page.last("@rightplace/cloudflare-core.discardUploads")).toEqual({ artifactIds: ["x1", "x2"] });
      expect(uploads()).toHaveLength(1);
    });

    it("goes on after a file that failed, and does nothing when the picker is closed or a folder is dropped", async () => {
      await openFiles({ "@rightplace/cloudflare-core.prepareUploads": () => ({ files: [{ artifactId: "a", name: "a.txt", bytes: 1 }, { artifactId: "b", name: "b.txt", bytes: 1 }], refused: [] }), "@rightplace/cloudflare-core.uploadPrepared": ({ key }) => { if (key === "a.txt") throw new Error("Quota exceeded"); return {}; } });
      await page.press("Upload");
      expect(page.container.textContent).toContain("1 file uploaded");
      expect(page.container.textContent).toContain("a.txt: Quota exceeded");
      await page.drop("D2", [], ["photos"]);
      expect(page.container.textContent).toContain("Folders cannot be uploaded yet");
    });
  });
});

describe("Settings > Deletion", () => {
  it("is off until turned on, and shows what was saved", async () => {
    let allowed = false;
    page = await openPage(Deletion, "cloudflare-core", { getDeletionSetting: () => ({ allowed }), setDeletionSetting: (p) => ({ allowed: (allowed = p.allowed as boolean) }) });
    const toggle = () => page.container.querySelector<HTMLElement>('[role="switch"]')!;
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await page.click(toggle());
    expect(page.last("setDeletionSetting")).toEqual({ allowed: true });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });
});
