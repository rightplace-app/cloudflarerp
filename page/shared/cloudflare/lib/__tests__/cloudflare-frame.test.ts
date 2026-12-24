import { expect, it, vi } from "vitest";

vi.mock("@rightplace/applet-sdk/v2", () => ({ useSidebarHost: () => undefined }));
vi.mock("@rightplace/ui", () => ({ Button: "button" }));
import { prepareConnection } from "../../components/CloudflareFrame.js";

async function prepare(selectedAccountId?: string) {
  const checkConnection = vi.fn(async () => ({ status: "connected" }));
  // Core refuses this read to a module: only the Overview owns the Resource type.
  const getConfig = vi.fn(async () => { throw new Error("does not own resource_type 'cloudflare'"); });
  const ctx = { sdk: { resource: { getConfig } }, methods: { "@rightplace/cloudflare-core.checkConnection": checkConnection } };
  await prepareConnection(ctx as never, "r1", { id: "c1", revision: 1, selectedAccountId } as never);
  return { checkConnection, getConfig };
}

it("opens a connected module without reading the Resource's settings", async () => {
  const { checkConnection, getConfig } = await prepare("acc");
  expect(checkConnection).not.toHaveBeenCalled();
  expect(getConfig).not.toHaveBeenCalled();
});

it("reads a new connection's accounts first, through the Overview's method", async () => {
  const { checkConnection, getConfig } = await prepare();
  expect(checkConnection).toHaveBeenCalledWith({ resourceId: "r1" });
  expect(getConfig).not.toHaveBeenCalled();
});
