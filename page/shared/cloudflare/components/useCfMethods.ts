// Frontend helpers shared by the cloudflare-* sub-applet pages.
//
// useCfMethods: typed access to ctx.methods + the mounted resourceId.
//   `call(name, params)` merges resourceId in automatically.
// useAsyncAction: busy/error wrapper every page uses for mutations.
//
// Method calls go through ctx.methods[name] — the same idiom the shipped
// cloudflare-core page and other v2 core-applets use.

import { useCallback, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { callMethod, type CallOptions } from "../lib/callMethod.js";
import { cfErrorMessage } from "../lib/formatError.js";

export interface CfMethods {
  resourceId: string;
  call: <T = unknown>(name: string, params?: Record<string, unknown>, options?: CallOptions) => Promise<T>;
}

export function useCfMethods(ctx: AppletCtx): CfMethods {
  const resourceId = ctx.resourceId ?? "";
  const call = useCallback(
    <T,>(name: string, params?: Record<string, unknown>, options?: CallOptions) =>
      callMethod<T>(ctx, name, { resourceId, ...(params ?? {}) }, undefined, options),
    [ctx, resourceId],
  );
  return { resourceId, call };
}

export function useAsyncAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runAction = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(cfErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, runAction };
}
