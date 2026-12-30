import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { expect, it } from "vitest";
import { loadTableState } from "../tablePersistence.js";

it("a kept view gives the button column no place, so new columns stand before it", async () => {
  const kept = { views: [{ id: "v", label: "Mine", sort: null, filters: [], columnOrder: ["size", "name", "actions"], columnWidths: {}, pinState: {} }, { id: "w", label: "Old" }], activeViewId: "v" };
  const ctx = { resourceId: "R1", sdk: { appletState: { get: async () => JSON.stringify(kept) } } } as unknown as AppletCtx;
  const state = await loadTableState(ctx, "table:r2", "All");
  expect(state.views.map((view) => view.columnOrder)).toEqual([["size", "name"], []]);
  expect(state.activeViewId).toBe("v");
});
