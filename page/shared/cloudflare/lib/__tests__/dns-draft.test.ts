import { describe, expect, it } from "vitest";
import { add, changesOf, conflicts, countChanges, dataOf, edit, emptyDraft, fullName, problemsOf, readPasted, rebase, remove, restore, reviewLines, rowsOf, ttlOf, undoOf, type DnsFields } from "../dnsDraft.js";
import type { CfDnsRecord } from "../types.js";

const Z = "example.com";
const record = (id: string, name: string, more: Partial<CfDnsRecord> = {}): CfDnsRecord => ({ id, zone_id: "z", type: "A", name: `${name}.${Z}`, content: "192.0.2.1", proxiable: true, proxied: true, ttl: 1, ...more });
const www = record("r1", "www"), old = record("r2", "old", { type: "CNAME", content: "pages.example.net", comment: "blog" });
const fields = (more: Partial<DnsFields>): DnsFields => ({ type: "A", name: "x", content: "192.0.2.1", proxied: false, ttl: 1, ...more });

describe("a draft", () => {
  it("keeps only what differs, and forgets a value that is back", () => {
    let d = edit(emptyDraft(), www, { content: "192.0.2.9", ttl: 300 }, www);
    expect(changesOf(d, Z).patches).toEqual([{ id: "r1", content: "192.0.2.9", ttl: 300 }]);
    d = edit(d, www, { content: "192.0.2.1" }, www);
    expect(changesOf(d, Z).patches).toEqual([{ id: "r1", ttl: 300 }]);
    expect(countChanges(edit(d, www, { ttl: 1 }, www))).toBe(0);
  });

  it("marks a deleted record, drops a row that was never sent, and takes each back", () => {
    let d = add(remove(emptyDraft(), "r2", old), [fields({})]);
    expect(rowsOf([www, old], d, Z).map((r) => r.state)).toEqual(["new", "same", "deleted"]);
    d = remove(d, d.added[0].key, undefined);
    expect(changesOf(d, Z)).toEqual({ deletes: [{ id: "r2" }], patches: [], posts: [] });
    expect(countChanges(restore(d, "r2"))).toBe(0);
  });

  it("is told in words, deletions first", () => {
    const d = add(edit(remove(emptyDraft(), "r2", old), www, { content: "192.0.2.9", proxied: false }, www), [fields({ type: "MX", name: "@", content: "mail.example.com", priority: 10 })]);
    expect(reviewLines(rowsOf([www, old], d, Z), d, Z).map((l) => [l.kind, l.text])).toEqual([
      ["delete", "CNAME old.example.com → pages.example.net, proxied"],
      ["change", "A www.example.com: content 192.0.2.1 → 192.0.2.9"],
      ["change", "A www.example.com: proxy on → off"],
      ["add", "MX example.com → mail.example.com (priority 10)"],
    ]);
  });

  it("notices what somebody else changed, and lays itself over that", () => {
    const d = edit(remove(emptyDraft(), "r2", old), www, { ttl: 300 }, www);
    expect(conflicts(d, [www, old])).toEqual([]);
    const moved = { ...www, content: "192.0.2.50" };
    expect(conflicts(d, [moved])).toEqual(["r1", "r2"]);
    const next = rebase(d, [moved]);
    expect(conflicts(next, [moved])).toEqual([]);
    expect(changesOf(next, Z)).toEqual({ deletes: [], patches: [{ id: "r1", ttl: 300 }], posts: [] });
  });

  it("can be taken back after it was sent", () => {
    const sent = add(edit(remove(emptyDraft(), "r2", old), www, { content: "192.0.2.9" }, www), [fields({ name: "new" })]);
    const undo = undoOf(sent, { posts: [record("r9", "new")] });
    expect(conflicts(undo, [{ ...www, content: "192.0.2.9" }, record("r9", "new")])).toEqual([]);
    expect(changesOf(undo, Z)).toEqual({
      deletes: [{ id: "r9" }], patches: [{ id: "r1", content: "192.0.2.1" }],
      posts: [{ type: "CNAME", name: "old.example.com", ttl: 1, proxied: true, content: "pages.example.net", comment: "blog" }],
    });
  });

  it("empties a comment, and sends SRV and CAA in parts", () => {
    const srv = record("s", "_sip._tcp", { type: "SRV", content: "5 5060 sip.example.com", priority: 1, proxied: false });
    expect(changesOf(edit(emptyDraft(), old, { comment: "" }, old), Z).patches).toEqual([{ id: "r2", comment: "" }]);
    expect(changesOf(edit(emptyDraft(), srv, { priority: 3 }, srv), Z).patches).toEqual([{ id: "s", data: { priority: 3, weight: 5, port: 5060, target: "sip.example.com" } }]);
    expect(dataOf(fields({ type: "CAA", content: '0 issue "letsencrypt.org"' }))).toEqual({ flags: 0, tag: "issue", value: "letsencrypt.org" });
  });
});

describe("what is wrong with a row", () => {
  const wrong = (more: Partial<DnsFields>, others: DnsFields[] = []) => problemsOf(fields(more), others);
  it("finds bad addresses, missing parts and names that cannot share", () => {
    expect(wrong({})).toEqual([]);
    expect(wrong({ content: "192.0.2.256" })).toEqual(["Not an IPv4 address"]);
    expect(wrong({ content: "192.0.2" })).toEqual(["Not an IPv4 address"]);
    expect(wrong({ type: "AAAA", content: "2001:db8::1" })).toEqual([]);
    expect(wrong({ type: "AAAA", content: "2001:db8::zz" })).toEqual(["Not an IPv6 address"]);
    expect(wrong({ type: "MX", content: "mail.example.com" })).toEqual(["The priority is missing"]);
    expect(wrong({ type: "TXT", content: "v", proxied: true })).toEqual(["TXT records cannot be proxied"]);
    expect(wrong({ ttl: 5 })).toHaveLength(1);
    expect(wrong({ type: "CNAME", content: "a.example.net" }, [fields({ type: "TXT", content: "v" })])).toEqual(["A CNAME must be the only record of its name"]);
    expect(wrong({}, [fields({})])).toEqual(["The same record is there twice"]);
  });
  it("judges only rows that were touched", () => {
    const odd = record("r3", "odd", { content: "not an address" });
    expect(rowsOf([odd], emptyDraft(), Z)[0].problems).toEqual([]);
    expect(rowsOf([odd], edit(emptyDraft(), odd, { ttl: 60 }, odd), Z)[0].problems).toEqual(["Not an IPv4 address"]);
  });
});

describe("pasted records", () => {
  const read = (text: string) => readPasted(text).rows.map((r) => [r.type, r.name, r.content, r.ttl, r.priority]);
  it("reads a table with column names, in any order", () => {
    expect(read("Host\tType\tPriority\tValue\tTTL\n@\tMX\t10\tmail.example.com\t1 h\nwww\tA\t\t192.0.2.5\tAuto")).toEqual([["MX", "@", "mail.example.com", 3600, 10], ["A", "www", "192.0.2.5", 1, undefined]]);
    expect(read('type,name,content\nTXT,@,"v=spf1 include:a.example, ~all"')).toEqual([["TXT", "@", "v=spf1 include:a.example, ~all", 1, undefined]]);
  });
  it("reads type first, and a zone file", () => {
    expect(read("A  www  192.0.2.5  300\nMX  @  mail.example.com  10  3600\nMX @ mail2.example.com 20")).toEqual([["A", "www", "192.0.2.5", 300, undefined], ["MX", "@", "mail.example.com", 3600, 10], ["MX", "@", "mail2.example.com", 1, 20]]);
    expect(read('; zone\n$ORIGIN example.com.\nwww 300 IN A 192.0.2.5\n@ IN MX 10 mail.example.com.\n_dmarc IN TXT "v=DMARC1; p=none"')).toEqual([
      ["A", "www", "192.0.2.5", 300, undefined], ["MX", "@", "mail.example.com.", 1, 10], ["TXT", "_dmarc", '"v=DMARC1; p=none"', 1, undefined],
    ]);
  });
  it("gives back the lines it could not read", () => {
    expect(readPasted("Please add these records:\nA\twww\t192.0.2.5").unread).toEqual(["Please add these records:"]);
  });
  it("knows times and names", () => {
    expect(["auto", "5 min", "1h", "300", "soon"].map(ttlOf)).toEqual([1, 300, 3600, 300, undefined]);
    expect(["@", "www", "www.example.com.", "WWW"].map((n) => fullName(n, Z))).toEqual([Z, "www.example.com", "www.example.com", "www.example.com"]);
  });
});
