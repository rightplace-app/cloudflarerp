import { describe, expect, it } from "vitest";

import { configToSave, splitIngress } from "../tunnel-config.js";

const loaded = {
  "warp-routing": { enabled: true },
  originRequest: { connectTimeout: 30 },
  ingress: [
    { hostname: "a.example.com", service: "http://localhost:1", originRequest: { noTLSVerify: true } },
    { path: "/api", service: "http://localhost:2" },
    { service: "http_status:503" },
  ],
};

describe("tunnel config", () => {
  it("saves back everything it loaded", () => {
    const { rules, catchAll } = splitIngress(loaded);
    expect(configToSave(loaded, rules, catchAll!.service!)).toEqual(loaded);
  });

  it("refuses a half-filled rule and drops an empty one", () => {
    expect(() => configToSave(loaded, [{ hostname: "b.example.com", service: "" }], "")).toThrow(/needs a service/);
    expect(configToSave({}, [{ hostname: "", service: "" }], "").ingress).toEqual([{ service: "http_status:404" }]);
  });
});
