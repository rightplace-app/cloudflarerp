// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import DnsPage from "../DnsPage.js";
import type { CfDnsRecord } from "../../lib/types.js";
import { openPage, type Answers } from "./harness.js";

const zone = (id: string, name: string) => ({ id, name, status: "active", paused: false, type: "full", development_mode: 0, name_servers: ["a.ns.example", "b.ns.example"] });
const record = (id: string, name: string, extra = {}) => ({ id, zone_id: "z1", type: "A", name, content: "192.0.2.1", proxiable: true, proxied: true, ttl: 1, comment: "kept", ...extra });

let zones: ReturnType<typeof zone>[];
let records: ReturnType<typeof record>[];
let answers: Answers;
let page: Awaited<ReturnType<typeof openPage>>;

beforeEach(() => {
  zones = [zone("z1", "example.com"), zone("z2", "example.org")];
  records = [record("r1", "www.example.com"), record("r2", "api.example.com", { proxied: false, ttl: 300 }), record("r3", "mail.example.com", { type: "MX", content: "mx.example.net", priority: 10, proxied: false })];
  answers = {
    syncZones: () => ({ count: 2 }),
    listZones: () => zones,
    getZone: ({ zoneId }) => ({ ...zones.find((z) => z.id === zoneId), development_mode: 10800 }),
    updateZoneSetting: () => ({}),
    purgeCache: () => ({}),
    syncDnsRecords: () => ({ count: 3 }),
    listDnsRecords: ({ zoneId }) => (zoneId === "z1" ? records : []),
    changeDnsRecords: ({ deletes = [], patches = [], posts = [] }) => {
      const gone = new Set((deletes as Array<{ id: string }>).map((d) => d.id));
      const changed = (patches as Array<{ id: string }>).map((p) => ({ ...records.find((r) => r.id === p.id)!, ...p }));
      const made = (posts as Array<Partial<CfDnsRecord>>).map((p, i) => record(`p${i}`, String(p.name), p));
      records = [...records.filter((r) => !gone.has(r.id)).map((r) => changed.find((c) => c.id === r.id) ?? r), ...made];
      return { patches: changed, posts: made };
    },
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

const COLUMNS = ["name", "type", "content", "proxied", "ttl", "priority", "comment", "state"];
const cell = (id: string, column: string) => page.row(id).querySelectorAll("td")[COLUMNS.indexOf(column)];
/** Double-click, type, Enter: as in a spreadsheet. */
async function typeInCell(id: string, column: string, value: string) {
  await act(async () => { cell(id, column).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  await page.settle(30);
  const input = page.container.querySelector<HTMLInputElement>("td input, td textarea") ?? document.querySelector<HTMLInputElement>(".smart-table input:focus, .smart-table textarea:focus");
  await page.type(input, value);
  await act(async () => { input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await page.settle(30);
}
const dialog = (name: string) => document.querySelector<HTMLElement>(`.comp-cloudflare-dns-${name}`)!;
const sent = () => page.names().filter((name) => name === "changeDnsRecords").length;

it("keeps what is typed in cells, shows it in the review, and sends it all in one call", async () => {
  await openRecords();
  await typeInCell("r2", "content", "192.0.2.99");
  await typeInCell("r2", "ttl", "1 h");
  await page.press("Delete", page.row("r1"));
  expect(cell("r2", "content").textContent).toBe("192.0.2.99");
  expect(cell("r2", "state").textContent).toBe("Edited");
  expect(cell("r1", "state").textContent).toBe("Deleted");
  expect(page.container.textContent).toContain("2 changes not sent yet");
  expect(page.drawer()).toBeNull(); // a click in a sheet does not open the details
  expect(sent()).toBe(0);
  await page.press("Review and send");
  expect(dialog("review").textContent).toContain("A api.example.com: content 192.0.2.1 → 192.0.2.99");
  expect(dialog("review").textContent).toContain("This can break live traffic.");
  await page.press("Send 2 changes");
  expect(page.last("changeDnsRecords")).toEqual({ zoneId: "z1", deletes: [{ id: "r1" }], patches: [{ id: "r2", content: "192.0.2.99", ttl: 3600 }] });
  expect(page.rowIds()).toEqual(["r2", "r3"]);
  expect(page.container.textContent).not.toContain("not sent yet");
});

it("does not send a wrong value, and takes one row or everything back", async () => {
  await openRecords();
  await typeInCell("r2", "content", "nonsense");
  expect(cell("r2", "state").textContent).toBe("Not an IPv4 address");
  await page.press("Review and send");
  await expect(page.press("Send 1 change")).rejects.toThrow("disabled");
  await page.press("Back to editing");
  await page.press("Take back", page.row("r2"));
  expect(cell("r2", "content").textContent).toBe("192.0.2.1");
  await page.press("Delete", page.row("r1"));
  await page.press("Discard");
  expect(cell("r1", "state").textContent).toBe("");
  expect(sent()).toBe(0);
});

it("keeps the changes and the reason when Cloudflare refuses them", async () => {
  await openRecords();
  answers.changeDnsRecords = () => { throw new Error("handler error: Record quota exceeded (1 of 1 writes completed; 0 with unknown outcome)"); };
  await page.press("Delete", page.row("r1"));
  await page.press("Review and send");
  await page.press("Send 1 change");
  expect(dialog("review").querySelector(".comp-cloudflare-dns-review__error")!.textContent).toBe("Record quota exceeded");
  await page.press("Back to editing");
  expect(cell("r1", "state").textContent).toBe("Deleted");
});

it("sends nothing over a record that somebody else changed meanwhile", async () => {
  await openRecords();
  await typeInCell("r2", "ttl", "600");
  records = records.map((r) => (r.id === "r2" ? { ...r, content: "192.0.2.60" } : r));
  await page.press("Review and send");
  await page.press("Send 1 change");
  expect(sent()).toBe(0);
  expect(dialog("review").textContent).toContain("A record was changed at Cloudflare since. Nothing was sent.");
  await page.press("Send 1 change");
  expect(page.last("changeDnsRecords")).toEqual({ zoneId: "z1", patches: [{ id: "r2", ttl: 600 }] });
  expect(records.find((r) => r.id === "r2")!.content).toBe("192.0.2.60");
});

it("takes a sent change back through the same review", async () => {
  await openRecords();
  await page.press("Delete", page.row("r3"));
  await typeInCell("r2", "content", "192.0.2.99");
  await page.press("Review and send");
  await page.press("Send 2 changes");
  await page.press("Sent");
  expect(dialog("sent").textContent).toContain("Deleted MX mail.example.com");
  await page.press("Undo", dialog("sent"));
  await page.press("Send 2 changes");
  expect(page.last("changeDnsRecords")).toMatchObject({ patches: [{ id: "r2", content: "192.0.2.1" }], posts: [{ type: "MX", name: "mail.example.com", priority: 10 }] });
});

it("keeps unsent changes while the page is away", async () => {
  await openRecords();
  await page.press("Delete", page.row("r1"));
  const { kept } = page;
  await page.close();
  page = await openPage(DnsPage, "cloudflare-dns", answers, kept);
  await page.press("Records", page.row("z1"));
  expect(cell("r1", "state").textContent).toBe("Deleted");
});

it("adds records from the form and from a pasted table", async () => {
  await openRecords();
  await page.press("Add record");
  await page.type(field(0), "new");
  await page.type(field(1), "192.0.2.7");
  await page.press("Add to changes", page.drawer()!);
  await page.press("Paste records");
  await page.type(dialog("paste").querySelector("textarea"), "Please add:\nMX\t@\tmx.example.net\t20\nTXT\t_dmarc\tv=DMARC1; p=none");
  expect(dialog("paste").textContent).toContain("Not a record: Please add:");
  await page.press("Add 2 records to the table");
  await page.press("Review and send");
  await page.press("Send 3 changes");
  expect(page.last("changeDnsRecords")).toEqual({ zoneId: "z1", posts: [
    { type: "A", name: "new.example.com", content: "192.0.2.7", ttl: 1, proxied: false },
    { type: "MX", name: "example.com", content: "mx.example.net", ttl: 1, proxied: false, priority: 20 },
    { type: "TXT", name: "_dmarc.example.com", content: "v=DMARC1; p=none", ttl: 1, proxied: false },
  ] });
});

it("edits a CAA record by its parts, and sends no content", async () => {
  records = [record("c1", "example.com", { type: "CAA", content: '0 issue "old.example"', proxied: false, data: { flags: 0, tag: "issue", value: "old.example" } })];
  await openRecords();
  await page.press("Open", page.row("c1"));
  await page.press("Edit details", page.drawer()!);
  expect([1, 2, 3].map((n) => field(n).value)).toEqual(["0", "issue", "old.example"]);
  await page.type(field(3), "letsencrypt.org");
  await page.press("Keep change", page.drawer()!);
  await page.press("Review and send");
  await page.press("Send 1 change");
  expect(page.last("changeDnsRecords")).toEqual({ zoneId: "z1", patches: [{ id: "c1", data: { flags: 0, tag: "issue", value: "letsencrypt.org" } }] });
});

it("never moves the details to another record by itself: not when rows change, not over unsaved text", async () => {
  await openRecords();
  await page.press("Open", page.row("r2"));
  records = [record("r0", "aaa.example.com"), ...records];
  await page.changedElsewhere();
  expect(page.rowIds()).toContain("r0");
  expect(page.title()).toBe("A api.example.com");
  await page.click(page.row("r1").querySelector("td")); // open details follow the chosen row
  expect(page.title()).toBe("A www.example.com");
  await page.press("Edit details", page.drawer()!);
  await page.type(field(1), "192.0.2.50");
  await page.click(page.row("r2").querySelector("td"));
  expect(page.title()).toBe("A www.example.com");
  await page.press("Open", page.row("r2"));
  await page.press("Discard", document.querySelector(".comp-cloudflare-confirm-modal")!);
  expect(page.title()).toBe("A api.example.com");
});

it("says so when the connection may not read DNS", async () => {
  answers.getCapabilities = () => ({ capabilities: { dns: "disabled" } });
  page = await openPage(DnsPage, "cloudflare-dns", answers);
  expect(document.body.textContent).toContain("This token doesn't grant DNS access");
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

it("Refresh reads the list again, and a failure is told without losing the rows", async () => {
  await openRecords();
  await page.press("Refresh");
  expect(page.names().slice(-2)).toEqual(["listDnsRecords", "listDnsRecords"]);
  answers.listDnsRecords = () => { throw new Error("Rate limited"); };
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
  answers.purgeCache = () => { throw new Error("Not allowed"); };
  await page.press("Purge");
  await page.press("Confirm");
  expect(page.container.textContent).toContain("Not allowed");
  await page.press("Refresh");
  expect(page.container.textContent).not.toContain("Not allowed");
  await page.type(page.container.querySelector('input[placeholder="Search..."]'), "zzz");
  await page.settle(400);
  expect(page.container.textContent).toContain("Nothing matches");
  expect(page.container.textContent).not.toContain("No DNS records");
});
