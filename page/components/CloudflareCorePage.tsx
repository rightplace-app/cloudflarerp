// Owner page of the Cloudflare applet: the dashboard of the account, and in the
// settings (`Account`) the account selection and what the connection may use. The areas (DNS, Storage, Workers, Tunnels,
// Zero Trust) are modules of this applet (`parentApplet` in their
// applet.json); `CloudflareFrame` lists them in the left sidebar and shows
// the connect view while no connection is assigned.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@rightplace/ui";
import { AlertTriangle, Cloud, RefreshCw } from "lucide-react";
import {
  CF_CAPABILITY_AREAS,
  type CfAccount,
  type CfCapabilityMap,
  type CloudflareResourceConfig,
} from "../shared/cloudflare/lib/types.js";
import { CfOverviewSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import { callMethod } from "../shared/cloudflare/lib/callMethod.js";
import { cfErrorMessage } from "../shared/cloudflare/lib/formatError.js";
import { OverviewDashboard } from "../overview/OverviewDashboard.js";
import { openCloudAccounts } from "../shared/cloudflare/components/CloudflareFrame.js";

const CORE = "@rightplace/cloudflare-core";

const AREA_LABELS: Record<string, string> = {
  zones: "Zones", dns: "DNS", workers: "Workers", pages: "Pages", queues: "Queues",
  r2: "R2", d1: "D1", kv: "KV", hyperdrive: "Hyperdrive", tunnels: "Tunnels",
  access: "Zero Trust Access", account: "Account",
};

interface Props {
  ctx: AppletCtx;
  /** The settings section: the account and what the connection may use, in place of the dashboard. */
  settings?: boolean;
}

export default function CloudflareCorePage({ ctx, settings }: Props) {
  const resourceId = ctx.resourceId ?? "";

  const [config, setConfig] = useState<CloudflareResourceConfig>({});
  const [status, setStatus] = useState<string>("loading");
  const [expiresSoon, setExpiresSoon] = useState(false);
  const [manualAccountId, setManualAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await ctx.sdk?.resource?.getConfig?.<CloudflareResourceConfig>(resourceId);
      setConfig(cfg ?? {});
    } catch {
      setConfig({});
    }
  }, [ctx, resourceId]);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await callMethod<{
        status: string;
        expiresSoon?: boolean;
        error?: string;
      }>(ctx, `${CORE}.checkConnection`, { resourceId });
      setStatus(res.status);
      setError(res.error ?? null);
      setExpiresSoon(!!res.expiresSoon);
    } catch (e) {
      setError(cfErrorMessage(e));
      setStatus("error");
    }
  }, [ctx, resourceId]);

  useEffect(() => {
    // What is known of the account first: the dashboard does not wait for the check.
    void loadConfig();
    void refreshStatus().then(loadConfig);
  }, [loadConfig, refreshStatus]);

  const connected = status === "connected";
  const accounts: CfAccount[] = config.accounts ?? [];
  const capabilities: CfCapabilityMap = config.capabilities ?? {};

  const manageConnection = () => {
    openCloudAccounts(ctx).catch((e) => setError(cfErrorMessage(e)));
  };

  const handleRescan = async () => {
    setBusy(true);
    setError(null);
    try {
      await callMethod(ctx, `${CORE}.scanCapabilities`, { resourceId });
      await loadConfig();
    } catch (e) {
      setError(cfErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSetAccount = async (accountId: string) => {
    if (!accountId) return;
    setBusy(true);
    setError(null);
    try {
      await callMethod(ctx, `${CORE}.setAccount`, { resourceId, accountId });
      await callMethod(ctx, `${CORE}.scanCapabilities`, { resourceId });
      await loadConfig();
      setManualAccountId("");
    } catch (e) {
      setError(cfErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const statusBadge = useMemo(() => {
    const cls =
      status === "connected"
        ? "bg-emerald-500/15 text-emerald-600"
        : status === "auth_expired"
          ? "bg-amber-500/15 text-amber-600"
          : "bg-muted text-muted-foreground";
    const label =
      status === "connected"
        ? "Connected"
        : status === "auth_expired"
          ? "Token expired"
          : status === "disconnected"
            ? "Not connected"
            : status === "loading"
              ? "Checking..."
              : "Error";
    return (
      <span className={`comp-cloudflare-core__status-badge rounded px-2 py-0.5 ${cls}`}>{label}</span>
    );
  }, [status]);

  const expiry = expiresSoon && (
    <div className="comp-cloudflare-core__expiry-warning flex items-center gap-2 border-b bg-amber-500/10 px-3 py-2 text-amber-600">
      <AlertTriangle className="h-4 w-4" />
      This API token expires within 14 days. Replace it in Cloud accounts.
    </div>
  );

  // Without an account nothing can be shown of it: the page below asks for one.
  if (!settings && config.defaultAccountId && (connected || status === "loading")) {
    return (
      <div className="comp-cloudflare-core flex h-full flex-col overflow-hidden">
        {expiry}
        <div className="min-h-0 flex-1"><OverviewDashboard key={config.defaultAccountId} ctx={ctx} status={connected ? null : statusBadge} onManage={manageConnection} /></div>
      </div>
    );
  }

  return (
    <div className="comp-cloudflare-core flex h-full flex-col overflow-hidden">
      <div
        className="comp-cloudflare-core__toolbar flex items-center gap-2 border-b px-3"
        style={{ height: "var(--toolbar-height)" }}
      >
        <Cloud className="h-4 w-4" />
        <span className="font-medium">Cloudflare</span>
        {statusBadge}
        <div className="flex-1" />
        <Button variant="ghost" size="sm" onClick={() => void refreshStatus().then(loadConfig)} disabled={busy}>
          <RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      {expiry}

      {status === "loading" ? <CfOverviewSkeleton /> : !connected ? (
        <div className="comp-cloudflare-core__connect space-y-3 p-4">
          <p>{status === "error" ? "The connection could not be checked." : "Cloudflare did not accept this connection."}</p>
          {error && <p role="alert" className="comp-cloudflare-core__error text-destructive">{error}</p>}
          <Button onClick={manageConnection} disabled={busy}>Open Cloud accounts</Button>
        </div>
      ) : (
        <div className="comp-cloudflare-core__content min-w-0 flex-1 overflow-auto">
          <OverviewPanel
            config={config}
            accounts={accounts}
            capabilities={capabilities}
            manualAccountId={manualAccountId}
            setManualAccountId={setManualAccountId}
            busy={busy}
            error={error}
            onSetAccount={handleSetAccount}
            onRescan={handleRescan}
            onManage={manageConnection}
          />
        </div>
      )}
    </div>
  );
}

function OverviewPanel({
  config,
  accounts,
  capabilities,
  manualAccountId,
  setManualAccountId,
  busy,
  error,
  onSetAccount,
  onRescan,
  onManage,
}: {
  config: CloudflareResourceConfig;
  accounts: CfAccount[];
  capabilities: CfCapabilityMap;
  manualAccountId: string;
  setManualAccountId: (v: string) => void;
  busy: boolean;
  error: string | null;
  onSetAccount: (id: string) => void;
  onRescan: () => void;
  onManage: () => void;
}) {
  return (
    <div className="comp-cloudflare-core__overview flex flex-col gap-6 p-4">
      <div className="comp-cloudflare-core__account max-w-xl space-y-2">
        <Label>Active account</Label>
        {accounts.length > 0 ? (
          <Select
            value={config.defaultAccountId ?? ""}
            onValueChange={(v) => onSetAccount(v)}
            disabled={busy || accounts.length <= 1}
          >
            <SelectTrigger className="comp-cloudflare-core__account-select">
              <SelectValue placeholder="Select account" />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="comp-cloudflare-core__account-manual space-y-1.5">
            <div className="flex items-center gap-2">
              <Input
                value={manualAccountId}
                onChange={(e) => setManualAccountId(e.target.value)}
                placeholder={config.defaultAccountId || "Account ID (32-char hex from your dashboard URL)"}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && manualAccountId.trim() && !busy)
                    onSetAccount(manualAccountId.trim());
                }}
              />
              <Button
                size="sm"
                onClick={() => onSetAccount(manualAccountId.trim())}
                disabled={busy || !manualAccountId.trim()}
              >
                Use account
              </Button>
            </div>
            <p className="comp-cloudflare-core__account-hint opacity-70">
              {config.accountsError
                ? `Couldn't list accounts automatically: ${config.accountsError} `
                : "This token can't list your accounts. "}
              Paste your Account ID — it's the hex string in
              dash.cloudflare.com/&lt;account-id&gt;.
              {config.defaultAccountId ? ` Current: ${config.defaultAccountId}` : ""}
            </p>
          </div>
        )}
      </div>

      <div className="comp-cloudflare-core__capabilities space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="font-medium">Capabilities</h3>
          <span className="opacity-70">
            {config.capabilitiesScannedAt
              ? `scanned ${new Date(config.capabilitiesScannedAt).toLocaleString()}`
              : "not scanned"}
          </span>
          <Button variant="ghost" size="sm" onClick={() => onRescan()} disabled={busy}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> Re-scan
          </Button>
        </div>
        <div className="grid max-w-2xl grid-cols-3 gap-2">
          {CF_CAPABILITY_AREAS.map((area) => {
            const state = capabilities[area] ?? "unknown";
            const cls =
              state === "enabled"
                ? "border-emerald-500/40"
                : state === "disabled"
                  ? "border-border opacity-70"
                  : "border-amber-500/40";
            return (
              <div
                key={area}
                className={`comp-cloudflare-core__capability rounded-md border px-3 py-2 ${cls}`}
              >
                <div className="font-medium">{AREA_LABELS[area] ?? area}</div>
                <div className="opacity-70">{state}</div>
              </div>
            );
          })}
        </div>
        {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
      </div>

      <div className="comp-cloudflare-core__danger space-y-2 border-t pt-4">
        <Button variant="outline" size="sm" onClick={() => onManage()} disabled={busy}>
          Manage connection in Cloud accounts
        </Button>
      </div>
    </div>
  );
}
