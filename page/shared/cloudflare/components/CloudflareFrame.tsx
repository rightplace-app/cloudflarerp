// Around every Cloudflare page: the shared menu in RightPlace's left sidebar, and the
// connect view in place of the page while this Applet has no Cloudflare connection.

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useSidebarHost, type AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { Cloud } from "lucide-react";
import { cfErrorMessage } from "../lib/formatError.js";
import { OVERVIEW_ID, cloudflareRowRequest, cloudflareSidebarModel, type ConnectionState } from "../lib/cloudflare-host-sidebar.js";

const SETTINGS_ROUTE = "/settings/cloud-servers";

/** Opens Settings > Cloud accounts over this page. Throws a sentence to show when it cannot. */
export async function openCloudAccounts(ctx: AppletCtx): Promise<void> {
  const answer = (await ctx.sdk.navigation?.setActiveRoute(SETTINGS_ROUTE)) as { opened?: boolean } | null | undefined | void;
  if (!answer?.opened) throw new Error("Open Settings > Cloud accounts in RightPlace.");
}

type MethodsBag = Record<string, (params: unknown) => Promise<unknown>>;

/** A new connection's accounts are read into the Resource before a module works with it. */
async function prepareConnection(ctx: AppletCtx, resourceId: string, assigned: { id: string; revision: number }): Promise<void> {
  const config = await ctx.sdk.resource?.getConfig?.<{ cloudServerId?: string; cloudServerRevision?: number }>(resourceId);
  if (config?.cloudServerId === assigned.id && config.cloudServerRevision === assigned.revision) return;
  await (ctx as unknown as { methods: MethodsBag }).methods["@rightplace/cloudflare-core.checkConnection"]({ resourceId });
}

export function CloudflareFrame({ ctx, slug, children }: { ctx: AppletCtx; slug: string; children: ReactNode }) {
  const resourceId = ctx.resourceId ?? "";
  const [connection, setConnection] = useState<ConnectionState>("loading");
  /** The assigned connection and its revision: the page starts again when it changes. */
  const [assignedKey, setAssignedKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let known: string | undefined;
    const read = async () => {
      try {
        const assigned = (await ctx.sdk.cloudServers?.connection(resourceId)) ?? null;
        if (!live) return;
        const next = assigned ? `${assigned.id}:${assigned.revision}` : "";
        // Once per connection: the check itself updates the Resource and is heard here again.
        if (known === next) return;
        known = next;
        if (assigned && slug !== OVERVIEW_ID) await prepareConnection(ctx, resourceId, assigned);
        if (!live) return;
        setAssignedKey(next);
        setConnection(assigned ? "assigned" : "none");
        setError(null);
      } catch (e) {
        if (!live) return;
        known = undefined;
        const message = cfErrorMessage(e);
        setConnection("error");
        // Core gives a saved connection to the released Applet only.
        setError(message.includes("http_profile_refused") ? "Dev mode cannot use a saved Cloudflare connection. End Dev mode to connect." : message);
      }
    };
    void read();
    // Settings assigns the connection to this Resource: the page follows without a reload.
    const stop = ctx.sdk.resourceEvents?.on(() => void read());
    return () => {
      live = false;
      stop?.();
    };
  }, [ctx, resourceId, slug]);

  const model = useMemo(() => cloudflareSidebarModel({ activeSlug: slug, connection }), [slug, connection]);
  useSidebarHost({
    ctx,
    model,
    onAction: (action) => {
      if (action.type !== "select" || action.id === slug) return;
      const request = cloudflareRowRequest(action.blockId, action.id, resourceId);
      if (request) void ctx.sdk.workspaces?.openResource?.(request)?.catch((e: unknown) => setError(cfErrorMessage(e)));
    },
  });

  const connect = useCallback(() => {
    setError(null);
    openCloudAccounts(ctx).catch((e) => setError(cfErrorMessage(e)));
  }, [ctx]);

  if (connection === "loading") return <div className="comp-cloudflare-frame__loading p-6 opacity-70">Loading...</div>;
  if (connection === "assigned") {
    return (
      <>
        {error && <p role="alert" className="comp-cloudflare-frame__error px-4 py-2 text-destructive">{error}</p>}
        <Fragment key={assignedKey}>{children}</Fragment>
      </>
    );
  }
  return (
    <div className="comp-cloudflare-connect flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <Cloud className="comp-cloudflare-connect__icon h-8 w-8" />
      <h2 className="comp-cloudflare-connect__title font-medium">Connect your Cloudflare account</h2>
      <p className="comp-cloudflare-connect__hint max-w-md opacity-70">
        Add a connection in Cloud accounts, then choose it for this Applet.
      </p>
      {error && <p role="alert" className="comp-cloudflare-connect__error max-w-md text-destructive">{error}</p>}
      <Button className="comp-cloudflare-connect__button" onClick={connect}>Connect Cloudflare</Button>
    </div>
  );
}
