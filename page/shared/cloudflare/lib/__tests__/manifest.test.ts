import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

// Core refuses a picked or dropped file to an Applet without these, and says so only when somebody tries.
it("a module that takes files from the person declares what Core asks for", () => {
  let checked = 0;
  for (const name of readdirSync("modules")) {
    const source = readdirSync(`modules/${name}/backend/src`).map((f) => readFileSync(`modules/${name}/backend/src/${f}`, "utf8")).join("\n");
    if (!/localFs\.(pickFiles?|claimDrop)/.test(source)) continue;
    checked++;
    expect(JSON.parse(readFileSync(`modules/${name}/applet.json`, "utf8")).scopes).toEqual(expect.arrayContaining(["native:capabilities", "fs:local:read"]));
  }
  expect(checked).toBe(1);
});
