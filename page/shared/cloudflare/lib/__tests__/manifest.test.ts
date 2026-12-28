import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

// Core refuses a picked or dropped file to an Applet without these, and says so only when somebody tries.
it("a module that takes files from the person declares what Core asks for", () => {
  let checked = 0;
  for (const at of [".", ...readdirSync("modules").map((name) => `modules/${name}`)]) {
    const source = readdirSync(`${at}/backend/src`).map((f) => readFileSync(`${at}/backend/src/${f}`, "utf8").split("#[cfg(test)]")[0]).join("\n");
    if (!/"(localFs\.(pickFiles?|claimDrop)|files\.stageUpload)"/.test(source)) continue;
    checked++;
    // Core also refuses a file to a module: only the Applet that declares the Resource type may take one.
    expect(at).toBe(".");
    expect(JSON.parse(readFileSync(`${at}/applet.json`, "utf8")).scopes).toEqual(expect.arrayContaining(["native:capabilities", "fs:local:read", "fs:local:write"])); // picked, copied, sent
  }
  expect(checked).toBe(1);
});

// CMS lends its file to storage.putObject, which hands the call to the main Applet. Core passes a lent file on only to a method
// whose Applet may read files itself.
it("the module between a lender and the main Applet may read files too", () => {
  expect(JSON.parse(readFileSync("modules/storage/applet.json", "utf8")).scopes).toEqual(expect.arrayContaining(["native:capabilities", "fs:local:read"]));
});
