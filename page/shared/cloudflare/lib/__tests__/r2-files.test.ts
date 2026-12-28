import { expect, it } from "vitest";
import { addressOf, contentTypeOf, sizeOf, stepsOf } from "../r2Files.js";

it("names folders, sizes and types", () => {
  expect(stepsOf("2026/12/")).toEqual([{ name: "2026", prefix: "2026/" }, { name: "12", prefix: "2026/12/" }]);
  expect([undefined, 0, 900, 2048, 20_000_000].map(sizeOf)).toEqual(["", "0 B", "900 B", "2.0 KB", "19 MB"]);
  expect(["A.PNG", "x.tar.gz", "README"].map(contentTypeOf)).toEqual(["image/png", "application/gzip", "application/octet-stream"]);
});

it("gives an address only when the bucket has one that works", () => {
  const trial = { url: "https://pub.r2.dev", kind: "trial" as const, ready: true };
  expect(addressOf([], "a")).toBeNull();
  expect(addressOf([{ url: "https://f.example", kind: "domain", ready: false }, trial], "2026/a b#1.png")).toBe("https://pub.r2.dev/2026/a%20b%231.png");
});
