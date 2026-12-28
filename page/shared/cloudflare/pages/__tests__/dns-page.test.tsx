// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import DnsPage from "../DnsPage.js";
import { openPage, type Answers } from "./harness.js";

const zone = (id: string, name: string) => ({ id, name, status: "active", paused: false, type: "full", development_mode: 0, name_servers: ["a.ns.example", "b.ns.example"] });
const record = (id: string, name: string, extra = {}) => ({ id, zone_id: "z1", type: "A", name, content: "192.0.2.1", proxiable: true, proxied: true, ttl: 1, comment: "kept", ...extra });

let zones: ReturnType<typeof zone>[];
let records: ReturnType<typeof record>[];
let answers: Answers;
let page: Awaited<ReturnType<typeof openPage>>;

beforeEach(() => {
  zones = [zone("z1", "example.com"), zone("z2", "example.org")];
  records = [record("r1", "www.example.com"), record("r2", "api.example.com", { proxied: false, ttl: 300 }), record("r3", "mail.example.com", { type: "MX", priority: 10 })];
  answers = {
    syncZones: () => ({ count: 2 }),
    listZones: () => zones,
    getZone: ({ zoneId }) => ({ ...zones.find((z) => z.id === zoneId), development_mode: 10800 }),
    updateZoneSetting: () => ({}),
    purgeCache: () => ({}),
    syncDnsRecords: () => ({ count: 3 }),
    listDnsRecords: ({ zoneId }) => (zoneId === "z1" ? records : []),
    createDnsRecord: (p) => { records = [...records, record("r9", String(p.name))]; return {}; },
    updateDnsRecord: (p) => { records = records.map((r) => (r.id === p.recordId ? { ...r, content: String(p.content) } : r)); return {}; },
    deleteDnsRecord: (p) => { records = records.filter((r) => r.id !== p.recordId); return {}; },
  };
});
afterEach(() => page.close());

async function openRecords() {
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  await page.press("Records", page.row("z1"));
}
const field = (n: number) => page.drawer()!.querySelectorAll("input")[n];

it("opens a zone's details in the drawer, and its records from the row or the drawer", async () => {
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  expect(page.names()).toEqual(["listZones"]);
  await page.press("Open", page.row("z2"));
  expect(page.title()).toBe("example.org");
  expect(page.drawer()!.textContent).toContain("a.ns.example");
  await page.press("DNS records", page.drawer()!);
  expect(page.last("listDnsRecords")).toEqual({ zoneId: "z2" });
  await page.press("Zones");
  await page.press("Records", page.row("z1"));
  expect(page.rowIds().sort()).toEqual(["r1", "r2", "r3"]);
  expect(page.row("r2").dataset).toMatchObject({ rpType: "cloudflare.dns-record", rpLabel: "A api.example.com", rpSource: "R1" });
});

it("a click on a cell opens the drawer too, and closing it lets the same row open again", async () => {
  await openRecords();
  await page.click(page.row("r1").querySelector("td"));
  expect(page.title()).toBe("A www.example.com");
  await page.press("Close details");
  expect(page.drawer()).toBeNull();
  await page.click(page.row("r1").querySelector("td"));
  expect(page.title()).toBe("A www.example.com");
});

it("edits a record with the fields the page always sent", async () => {
  await openRecords();
  await page.press("Open", page.row("r2"));
  await page.press("Edit details", page.drawer()!);
  await page.type(field(1), "192.0.2.99");
  await page.press("Save", page.drawer()!);
  expect(page.last("updateDnsRecord")).toEqual({ zoneId: "z1", recordId: "r2", type: "A", name: "api.example.com", content: "192.0.2.99", ttl: 300, proxied: false, priority: undefined });
  expect(page.drawer()!.querySelector("form")).toBeNull();
  expect(page.drawer()!.textContent).toContain("192.0.2.99");
});

it("adds a record, and stays open with the reason when Cloudflare refuses it", async () => {
  await openRecords();
  const create = answers.createDnsRecord;
  answers.createDnsRecord = () => { throw new Error("Content for A record must be a valid IPv4 address."); };
  await page.press("Add record");
  await page.type(field(0), "new");
  await page.type(field(1), "nonsense");
  await page.press("Create", page.drawer()!);
  expect(page.drawer()!.querySelector('[role="alert"]')!.textContent).toContain("valid IPv4");
  expect(field(1).value).toBe("nonsense");
  answers.createDnsRecord = create;
  await page.type(field(1), "192.0.2.7");
  await page.press("Create", page.drawer()!);
  expect(page.last("createDnsRecord")).toEqual({ zoneId: "z1", type: "A", name: "new", content: "192.0.2.7", ttl: 1, proxied: false, priority: undefined });
  expect(page.drawer()).toBeNull();
  expect(page.rowIds()).toContain("r9");
});

it("edits a CAA record by its parts, and sends no content", async () => {
  records = [record("c1", "example.com", { type: "CAA", content: '0 issue "old.example"', data: { flags: 0, tag: "issue", value: "old.example" } })];
  await openRecords();
  await page.press("Open", page.row("c1"));
  await page.press("Edit details", page.drawer()!);
  expect([1, 2, 3].map((n) => field(n).value)).toEqual(["0", "issue", "old.example"]);
  await page.type(field(3), "letsencrypt.org");
  await page.press("Save", page.drawer()!);
  expect(page.last("updateDnsRecord")).toEqual({ zoneId: "z1", recordId: "c1", type: "CAA", name: "example.com", data: { flags: 0, tag: "issue", value: "letsencrypt.org" }, ttl: 1, proxied: false });
});

it("says so when the connection may not read DNS", async () => {
  answers.getCapabilities = () => ({ capabilities: { dns: "disabled" } });
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  expect(document.body.textContent).toContain("This token doesn't grant DNS access");
});

it("deletes a record only after it was confirmed, and closes its drawer", async () => {
  await openRecords();
  await page.press("Open", page.row("r1"));
  await page.press("Delete", page.row("r1"));
  expect(page.names()).not.toContain("deleteDnsRecord");
  await page.press("Cancel");
  await page.press("Delete", page.row("r1"));
  await page.press("Delete", document.querySelector(".comp-cloudflare-confirm-modal")!);
  expect(page.last("deleteDnsRecord")).toEqual({ zoneId: "z1", recordId: "r1" });
  expect(page.rowIds()).not.toContain("r1");
  expect(page.drawer()).toBeNull();
});

it("never moves to another record by itself: not when rows change, not over unsaved changes", async () => {
  await openRecords();
  await page.click(page.row("r2").querySelector("td"));
  records = [record("r0", "aaa.example.com"), ...records];
  await page.changedElsewhere();
  expect(page.rowIds()).toContain("r0");
  expect(page.title()).toBe("A api.example.com");

  await page.press("Edit details", page.drawer()!);
  await page.type(field(1), "192.0.2.50");
  await page.click(page.row("r1").querySelector("td"));
  expect(page.title()).toBe("A api.example.com");
  records = records.map((r) => (r.id === "r2" ? { ...r, content: "192.0.2.60" } : r));
  await page.changedElsewhere();
  expect(field(1).value).toBe("192.0.2.50");

  await page.press("Open", page.row("r1"));
  expect(page.title()).toBe("A api.example.com");
  await page.press("Discard");
  expect(page.title()).toBe("A www.example.com");
});

it("keeps development mode and purge, with the calls they made before", async () => {
  await openRecords();
  await page.press("Dev mode: off");
  expect(page.last("updateZoneSetting")).toEqual({ zoneId: "z1", settingId: "development_mode", value: "on" });
  expect(page.has("Dev mode: on")).toBe(true);
  await page.press("Purge");
  expect(page.names()).not.toContain("purgeCache");
  await page.press("Confirm");
  expect(page.last("purgeCache")).toEqual({ zoneId: "z1" });
});

it("Refresh reads from Cloudflare first, and a failure is told without losing the rows", async () => {
  await openRecords();
  await page.press("Refresh");
  expect(page.names().slice(-2)).toEqual(["syncDnsRecords", "listDnsRecords"]);
  answers.syncDnsRecords = () => { throw new Error("Rate limited"); };
  await page.press("Refresh");
  expect(page.container.textContent).toContain("Rate limited");
  expect(page.rowIds()).toHaveLength(3);
});

it("opens again as it was left", async () => {
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  await page.press("Open", page.row("z2"));
  const { kept } = page;
  await page.close();
  page = await openPage(DnsPage, "cloudflare-dns", answers, kept);
  expect(page.title()).toBe("example.org");
});

it("keeps each Resource's table apart, and writes nothing over a state it could not read", async () => {
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  await page.press("Open", page.row("z2"));
  const { kept } = page;
  await page.close();
  page = await openPage(DnsPage, "cloudflare-dns", answers, kept, "R2");
  expect(page.drawer()).toBeNull();
  await page.close();
  const unreadable = { "table:zones@R1": "unreadable" };
  page = await openPage(DnsPage, "cloudflare-dns", answers, unreadable);
  await page.press("Open", page.row("z1"));
  await page.settle(900);
  expect(unreadable).toEqual({ "table:zones@R1": "unreadable" });
});

/** An answer that comes when the test says so. */
function later() {
  let finish!: (value?: unknown) => void;
  let refuse!: (error: Error) => void;
  const answer = new Promise((resolve, reject) => { finish = resolve; refuse = reject; });
  return { answer, finish, refuse };
}

async function editContent(row: string, value: string) {
  await page.press("Open", page.row(row));
  await page.press("Edit details", page.drawer()!);
  await page.type(field(1), value);
}

it("a drawer left while it saves is left when that is done, and stays when it is refused", async () => {
  await openRecords();
  const update = answers.updateDnsRecord;
  const refused = later();
  answers.updateDnsRecord = () => refused.answer;
  await editContent("r1", "192.0.2.20");
  await page.press("Save", page.drawer()!);
  await page.press("Open", page.row("r2"));
  expect(page.title()).toBe("A www.example.com");
  refused.refuse(new Error("Refused by Cloudflare"));
  await page.settle(20);
  expect(page.title()).toBe("A www.example.com");
  expect(page.drawer()!.textContent).toContain("Refused by Cloudflare");
  expect(field(1).value).toBe("192.0.2.20");

  const saved = later();
  answers.updateDnsRecord = (p) => saved.answer.then(() => update(p));
  await page.press("Save", page.drawer()!);
  await page.press("Open", page.row("r2"));
  saved.finish();
  await page.settle(50);
  expect(page.title()).toBe("A api.example.com");
  expect(records.find((r) => r.id === "r1")!.content).toBe("192.0.2.20");
});

it("a slow list shows the first answer after a save, not the last begun", async () => {
  await openRecords();
  const [first, second] = [later(), later()];
  const queue = [first, second];
  answers.listDnsRecords = async () => { const mine = queue.shift()!; await mine.answer; return records; };
  await editContent("r1", "192.0.2.20");
  await page.press("Save", page.drawer()!);
  await page.changedElsewhere(); // the page's own save, told by RightPlace: a second read begins
  first.finish();
  await page.settle(20);
  expect(page.drawer()!.querySelector("form")).toBeNull();
  expect(page.drawer()!.textContent).toContain("192.0.2.20");
  second.finish();
  await page.settle(20);
});

it("says when the record changed elsewhere during an edit", async () => {
  await openRecords();
  await editContent("r2", "192.0.2.50");
  records = records.map((r) => (r.id === "r2" ? { ...r, ttl: 60 } : r));
  await page.changedElsewhere();
  expect(page.drawer()!.textContent).toContain("The record changed elsewhere");
});

it("what is typed after a discard is guarded again", async () => {
  await openRecords();
  await page.press("Add record");
  await page.type(field(0), "first");
  await page.press("Zones");
  await page.press("Cancel", document.querySelector(".comp-cloudflare-confirm-modal")!);
  expect(field(0).value).toBe("first");
  await page.press("Open", page.row("r1"));
  await page.press("Discard");
  await page.press("Edit details", page.drawer()!);
  await page.type(field(1), "192.0.2.77");
  await page.click(page.row("r2").querySelector("td"));
  expect(field(1).value).toBe("192.0.2.77");
});

it("Refresh takes an old error away, and a search without a match does not call the zone empty", async () => {
  await openRecords();
  answers.deleteDnsRecord = () => { throw new Error("Not allowed"); };
  await page.press("Delete", page.row("r1"));
  await page.press("Delete", document.querySelector(".comp-cloudflare-confirm-modal")!);
  expect(page.container.textContent).toContain("Not allowed");
  await page.press("Refresh");
  expect(page.container.textContent).not.toContain("Not allowed");
  await page.type(page.container.querySelector('input[placeholder="Search..."]'), "zzz");
  await page.settle(400);
  expect(page.container.textContent).toContain("Nothing matches");
  expect(page.container.textContent).not.toContain("No DNS records");
});
