import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLOUDFLARE_MODULES, cloudflareRowRequest, cloudflareSidebarModel } from "../cloudflare-host-sidebar.js";

describe("Cloudflare sidebar", () => {
  it("lists every module, connected or not, as the manifests name them", () => {
    const manifests = readdirSync("modules")
      .map((name) => JSON.parse(readFileSync(`modules/${name}/applet.json`, "utf8")))
      .sort((a, b) => a.subOrder - b.subOrder)
      .map((m) => ({ slug: m.id.split("/")[1], label: m.subLabel, icon: m.subIcon }));
    expect(CLOUDFLARE_MODULES).toEqual(manifests);
    const model = cloudflareSidebarModel({ activeSlug: "cloudflare-dns", connection: "none" });
    expect(model.status?.text).toBe("Not connected");
    expect(JSON.stringify(model.body)).toContain('"selected":["cloudflare-dns"]');
  });

  it("opens the overview's own tab and each module's tab, and nothing else", () => {
    expect(cloudflareRowRequest("cloudflare-main", "cloudflare-core", "r1")).toEqual({ resourceId: "r1" });
    expect(cloudflareRowRequest("cloudflare-modules", "cloudflare-dns", "r1")).toEqual({
      resourceId: "r1",
      tabPath: "/tab/applet/@rightplace/cloudflare-dns/r1",
    });
    // Pages is a menu of its own over the Workers module.
    expect(cloudflareRowRequest("cloudflare-modules", "cloudflare-pages", "r1")?.tabPath).toBe("/tab/applet/@rightplace/cloudflare-workers/r1");
    expect(cloudflareRowRequest("cloudflare-modules", "other", "r1")).toBeNull();
  });
});
