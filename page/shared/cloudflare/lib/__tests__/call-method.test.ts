import { expect, it, vi } from "vitest";
import { callMethod } from "../callMethod.js";
import { cfErrorMessage } from "../formatError.js";

const busy = { code: "HANDLER_OFFLINE", message: "target not available for x (every dedicated portable runner is busy; try again shortly) on resource x" };

it("makes a call again that never began, and says so in plain words when it stays that way", async () => {
  const x = vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(new Error(busy.message)).mockResolvedValue(7);
  expect(await callMethod({ methods: { x } }, "x", {}, [0, 0])).toBe(7);
  const never = vi.fn().mockRejectedValue(busy);
  await expect(callMethod({ methods: { x: never } }, "x", {}, [0, 0])).rejects.toThrow("RightPlace is busy with other Applets");
  expect(never).toHaveBeenCalledTimes(3);
});

it("makes a call that failed for another reason once only", async () => {
  const x = vi.fn().mockRejectedValue(new Error("Authentication error"));
  await expect(callMethod({ methods: { x } }, "x", {}, [0, 0])).rejects.toThrow("Authentication error");
  expect(x).toHaveBeenCalledTimes(1);
});

it("tells Cloudflare's own words, and only then more when a change may have gone through", () => {
  expect(cfErrorMessage(new Error("handler error: Authentication error (1 of 1 writes completed; 0 with unknown outcome)"))).toBe("Authentication error");
  expect(cfErrorMessage("handler error: timeout (0 of 1 writes completed; 1 with unknown outcome)")).toBe("timeout. The change may have been made: press Refresh to see.");
});
