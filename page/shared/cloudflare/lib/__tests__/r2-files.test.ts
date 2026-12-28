import { expect, it } from "vitest";
import { addressOf, contentTypeOf, folderNameProblem, sizeOf, stepsOf, treeOf } from "../r2Files.js";

it("names folders, sizes and types", () => {
  expect(stepsOf("2026/12/")).toEqual([{ name: "2026", prefix: "2026/" }, { name: "12", prefix: "2026/12/" }]);
  expect(stepsOf("/images/")).toEqual([{ name: "/", prefix: "/" }, { name: "images", prefix: "/images/" }]);
  expect(stepsOf("")).toEqual([]);
  expect([undefined, 0, 900, 2048, 20_000_000].map(sizeOf)).toEqual(["", "0 B", "900 B", "2.0 KB", "19 MB"]);
  expect(["A.PNG", "x.tar.gz", "README"].map(contentTypeOf)).toEqual(["image/png", "application/gzip", "application/octet-stream"]);
});

it("gives an address only when the bucket has one that works", () => {
  const trial = { url: "https://pub.r2.dev", kind: "trial" as const, ready: true };
  expect(addressOf([], "a")).toBeNull();
  expect(addressOf([{ url: "https://f.example", kind: "domain", ready: false }, trial], "2026/a b#1.png")).toBe("https://pub.r2.dev/2026/a%20b%231.png");
});

it("puts the rows of a deep folder under the folders that lead to it", () => {
  const { root, open } = treeOf("2026/12/", [{ key: "2026/12/a.png", name: "a.png", folder: false, size: 5, modified: "2026-12-01T00:00:00Z" }]);
  expect([root[0].id, root[0].children![0].id, open!.id]).toEqual(["2026/", "2026/12/", "2026/12/"]);
  expect(open!.children).toEqual([{ id: "2026/12/a.png", name: "a.png", type: "file", size: 5, modifiedAt: Date.UTC(2026, 11, 1) }]);
  expect(treeOf("", []).open).toBeNull();
  expect(["a b", "a/b", ".."].map((name) => folderNameProblem(name) === null)).toEqual([true, false, false]);
});
