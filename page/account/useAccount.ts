// The connection of this Applet: which account it shows, whether Cloudflare accepts it, and what it may open.

import { useCallback, useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { connectAccount, disconnectAccount, useAccountWindow, type ConnectMethod } from "../shared/cloudflare/components/accountWindow.js";
import { callMethod } from "../shared/cloudflare/lib/callMethod.js";
import { cfErrorMessage } from "../shared/cloudflare/lib/formatError.js";
import { CF_CAPABILITY_AREAS, type CfAccount, type CfCapabilityArea, type CfCapabilityState, type CloudflareResourceConfig } from "../shared/cloudflare/lib/types.js";

const CORE = "@rightplace/cloudflare-core";

export const AREA_LABELS: Record<CfCapabilityArea, string> = {
  zones: "Websites", dns: "DNS", workers: "Workers", pages: "Pages", queues: "Queues", r2: "R2", d1: "D1", kv: "KV",
  hyperdrive: "Hyperdrive", tunnels: "Tunnels", access: "Zero Trust Access", account: "Account",
};

export type AccountStatus = "loading" | "connected" | "auth_expired" | "disconnected" | "error";

export interface Account {
  status: AccountStatus;
  expiresSoon: boolean;
  error: string | null;
  busy: boolean;
  config: CloudflareResourceConfig;
  accounts: CfAccount[];
  /** The chosen account's name; its id when the connection may not list accounts. */
  name: string | null;
  areas: Array<{ area: CfCapabilityArea; label: string; state: CfCapabilityState }>;
  refresh: () => Promise<void>;
  checkAgain: () => Promise<void>;
  choose: (accountId: string) => Promise<void>;
  connect: (method: ConnectMethod) => Promise<void>;
  disconnect: () => Promise<void>;
}

export function useAccount(ctx: AppletCtx): Account {
  const resourceId = ctx.resourceId ?? "";
  const framed = useAccountWindow() !== null;
  const [config, setConfig] = useState<CloudflareResourceConfig>({});
  const [status, setStatus] = useState<AccountStatus>("loading");
  const [expiresSoon, setExpiresSoon] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      setConfig((await ctx.sdk?.resource?.getConfig?.<CloudflareResourceConfig>(resourceId)) ?? {});
    } catch {
      setConfig({});
    }
  }, [ctx, resourceId]);

  const refresh = useCallback(async () => {
    try {
      const res = await callMethod<{ status: AccountStatus; expiresSoon?: boolean; error?: string }>(ctx, `${CORE}.checkConnection`, { resourceId });
      setStatus(res.status);
      setError(res.error ?? null);
      setExpiresSoon(!!res.expiresSoon);
    } catch (e) {
      setError(cfErrorMessage(e));
      setStatus("error");
    }
    await loadConfig();
  }, [ctx, resourceId, loadConfig]);

  useEffect(() => {
    // What is known of the account first: the dashboard does not wait for the check.
    void loadConfig();
    void refresh();
  }, [loadConfig, refresh]);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(cfErrorMessage(e)); } finally { setBusy(false); }
  }, []);
  // The frame starts its page again when the connection changed; without one this does it.
  const after = useCallback(async ({ changed }: { changed: boolean }) => { if (changed && !framed) await refresh(); }, [framed, refresh]);

  const accounts = config.accounts ?? [];
  const chosen = config.defaultAccountId;
  return {
    status, expiresSoon, error, busy, config, accounts,
    name: chosen ? accounts.find((one) => one.id === chosen)?.name ?? `Account ${chosen}` : null,
    areas: CF_CAPABILITY_AREAS.map((area) => ({ area, label: AREA_LABELS[area], state: config.capabilities?.[area] ?? "unknown" })),
    refresh,
    checkAgain: () => run(async () => {
      await callMethod(ctx, `${CORE}.scanCapabilities`, { resourceId });
      await refresh();
    }),
    choose: (accountId) => run(async () => {
      if (!accountId || accountId === chosen) return;
      await callMethod(ctx, `${CORE}.setAccount`, { resourceId, accountId });
      await callMethod(ctx, `${CORE}.scanCapabilities`, { resourceId });
      await loadConfig();
    }),
    connect: (method) => run(async () => after(await connectAccount(ctx, method))),
    disconnect: () => run(async () => after(await disconnectAccount(ctx))),
  };
}
