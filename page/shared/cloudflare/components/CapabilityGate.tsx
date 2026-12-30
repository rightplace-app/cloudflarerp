// Wraps a sub-applet page. When the owner's capability scan marked this
// area disabled, says so and offers the way to the permission instead of
// letting every call 403. `unknown`/`enabled` both render children (the
// page's own calls surface real errors inline).

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { CfCapabilityArea, CfCapabilityMap } from "../lib/types.js";
import { Button } from "@rightplace/ui";
import { connectAccount, type ConnectMethod } from "./accountWindow.js";
import { cfErrorMessage } from "../lib/formatError.js";
import { CfError } from "./CfPageBar.js";
import { useCfMethods } from "./useCfMethods.js";

interface Props {
  ctx: AppletCtx;
  area: CfCapabilityArea;
  label: string;
  /** What went wrong on the page: not shown when the token is the reason. */
  error?: string | null;
  children: ReactNode;
}

export function CapabilityGate({ ctx, area, label, error, children }: Props) {
  const { call } = useCfMethods(ctx);
  // Until it is known the page shows, with its own signs of loading.
  const [state, setState] = useState<"enabled" | "disabled" | "unknown">("unknown");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // Core gives the Resource's settings to the main Applet only, so a module page asks it.
        const { capabilities } = await call<{ capabilities: CfCapabilityMap }>("@rightplace/cloudflare-core.getCapabilities");
        if (!cancelled) setState(capabilities[area] ?? "unknown");
      } catch {
        if (!cancelled) setState("unknown");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [call, area]);

  if (state === "disabled") return <NoPermission ctx={ctx} label={label} />;
  if (error === undefined) return <>{children}</>;
  return (
    <div className="comp-cloudflare-capability-gate flex h-full min-h-0 flex-col">
      <CfError>{error}</CfError>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

function NoPermission({ ctx, label }: { ctx: AppletCtx; label: string }) {
  const [method, setMethod] = useState<ConnectMethod | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    ctx.sdk.cloudServers?.connection(ctx.resourceId ?? "").then((now) => live && setMethod(now?.authMode ?? "oauth"), () => live && setMethod("oauth"));
    return () => { live = false; };
  }, [ctx]);
  // The frame starts the page again once the connection changed.
  const connect = () => { setFailed(null); if (method) connectAccount(ctx, method).catch((e) => setFailed(cfErrorMessage(e))); };
  return (
    <div className="comp-cloudflare-capability-gate flex flex-col items-center gap-2 p-8 text-center">
      <p className="font-medium">No permission for {label}</p>
      <p className="max-w-md opacity-70">
        {method === "api_token" ? `The API token of this connection may not open it. Add ${label} to the token at Cloudflare and check again under Manage account on the Overview, or enter another token.` : "Sign in to Cloudflare again and allow it there."}
      </p>
      <Button className="mt-2" disabled={!method} onClick={connect}>{method === "api_token" ? "Enter another token" : "Sign in again"}</Button>
      {failed && <p role="alert" className="max-w-md text-destructive">{failed}</p>}
    </div>
  );
}
