// Tunnels list → detail (live connectors + ingress editor).

import { useCallback, useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input } from "@rightplace/ui";
import { ArrowLeft, Plus, RefreshCw, Trash2 } from "lucide-react";
import { CfTable } from "@shared/cloudflare/components/CfTable.js";
import { CapabilityGate } from "@shared/cloudflare/components/CapabilityGate.js";
import { ConfirmModal } from "@shared/cloudflare/components/ConfirmModal.js";
import { NamePromptModal } from "@shared/cloudflare/components/NamePromptModal.js";
import { useAsyncAction, useCfMethods } from "@shared/cloudflare/components/useCfMethods.js";
import type { CfTunnel, CfTunnelConnection } from "@shared/cloudflare/lib/types.js";

const T = "@rightplace/cloudflare-tunnels";

interface IngressRule {
  hostname?: string;
  service?: string;
  path?: string;
}
interface TunnelConfig {
  ingress?: IngressRule[];
  [k: string]: unknown;
}

function statusColor(status?: string): string {
  if (status === "healthy") return "text-emerald-600";
  if (status === "degraded") return "text-amber-600";
  return "text-muted-foreground";
}

export default function TunnelsPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, runAction } = useAsyncAction();

  const [tunnels, setTunnels] = useState<CfTunnel[]>([]);
  const [tunnel, setTunnel] = useState<(CfTunnel & { connections?: CfTunnelConnection[] }) | null>(null);
  const [rows, setRows] = useState<IngressRule[]>([]);
  const [catchAll, setCatchAll] = useState("http_status:404");
  const [createModal, setCreateModal] = useState(false);
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);

  const loadTunnels = useCallback(
    (sync = false) =>
      runAction(async () => {
        if (sync) await call(`${T}.syncTunnels`);
        setTunnels(await call<CfTunnel[]>(`${T}.listTunnels`));
      }),
    [call, runAction],
  );

  useEffect(() => {
    void loadTunnels();
  }, [loadTunnels]);

  const openTunnel = (t: CfTunnel) =>
    runAction(async () => {
      const full = await call<CfTunnel & { connections?: CfTunnelConnection[] }>(`${T}.getTunnel`, { tunnelId: t.id });
      setTunnel(full);
      const cfg = (await call<{ config?: TunnelConfig }>(`${T}.getTunnelConfig`, { tunnelId: t.id }).catch(() => ({}))) as {
        config?: TunnelConfig;
      };
      const ingress = cfg.config?.ingress ?? [];
      const catchAllRule = ingress.length > 0 && ingress[ingress.length - 1].hostname === undefined ? ingress[ingress.length - 1] : null;
      setRows(catchAllRule ? ingress.slice(0, -1) : ingress);
      setCatchAll(catchAllRule?.service ?? "http_status:404");
    });

  const saveConfig = () => {
    if (!tunnel) return;
    const ingress: IngressRule[] = [
      ...rows.filter((r) => (r.hostname ?? "").trim() && (r.service ?? "").trim()),
      { service: catchAll.trim() || "http_status:404" },
    ];
    void runAction(async () => {
      await call(`${T}.updateTunnelConfig`, { tunnelId: tunnel.id, config: { ingress } });
    });
  };

  return (
    <CapabilityGate ctx={ctx} area="tunnels" label="Tunnels">
      <div className="comp-cloudflare-tunnels flex h-full flex-col overflow-hidden">
        <div
          className="comp-cloudflare-tunnels__toolbar flex items-center gap-2 border-b px-3"
          style={{ height: "var(--toolbar-height)" }}
        >
          {tunnel ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setTunnel(null)}>
                <ArrowLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="font-medium">{tunnel.name}</span>
              <span className={statusColor(tunnel.status)}>{tunnel.status ?? "inactive"}</span>
              <div className="flex-1" />
              <Button size="sm" onClick={saveConfig} disabled={busy}>
                Save config
              </Button>
            </>
          ) : (
            <>
              <span className="font-medium">Tunnels</span>
              <div className="flex-1" />
              <Button size="sm" onClick={() => setCreateModal(true)} disabled={busy}>
                <Plus className="mr-1 h-3.5 w-3.5" /> New tunnel
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void loadTunnels(true)} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>

        {error && <p className="mx-3 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}

        <div className="comp-cloudflare-tunnels__content min-h-0 flex-1 overflow-auto">
          {!tunnel ? (
            <CfTable<CfTunnel>
              bem="comp-cloudflare-tunnels__list"
              rpType="cloudflare.tunnel"
              resourceId={resourceId}
              rows={tunnels}
              rowId={(t) => t.id}
              rowLabel={(t) => t.name}
              onRowClick={openTunnel}
              emptyText="No tunnels."
              columns={[
                { key: "name", label: "Tunnel", render: (t) => <span className="font-medium">{t.name}</span> },
                { key: "status", label: "Status", render: (t) => <span className={statusColor(t.status)}>{t.status ?? "inactive"}</span> },
                { key: "created", label: "Created", render: (t) => t.created_at ?? "" },
              ]}
              actions={(t) => (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      title: "Delete tunnel",
                      message: `Delete tunnel ${t.name}? Connectors will lose their route.`,
                      run: async () => {
                        await call(`${T}.deleteTunnel`, { tunnelId: t.id });
                        await loadTunnels();
                      },
                    })
                  }
                >
                  Delete
                </Button>
              )}
            />
          ) : (
            <div className="comp-cloudflare-tunnels__detail flex flex-col gap-4 p-3">
              <div className="space-y-1">
                <h4 className="font-medium">Connectors</h4>
                <CfTable<CfTunnelConnection>
                  bem="comp-cloudflare-tunnels__connectors"
                  rpType="cloudflare.tunnel-connector"
                  resourceId={resourceId}
                  rows={tunnel.connections ?? []}
                  rowId={(c) => c.id ?? `${c.colo_name}-${c.opened_at}`}
                  rowLabel={(c) => c.colo_name ?? "connector"}
                  emptyText="No active connectors (no cloudflared running for this tunnel)."
                  columns={[
                    { key: "colo", label: "Colo", render: (c) => c.colo_name ?? "" },
                    { key: "origin", label: "Origin IP", render: (c) => c.origin_ip ?? "" },
                    { key: "opened", label: "Opened", render: (c) => c.opened_at ?? "" },
                    { key: "pending", label: "State", render: (c) => (c.is_pending_reconnect ? "reconnecting" : "connected") },
                  ]}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <h4 className="font-medium">Ingress rules</h4>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setRows((r) => [...r, { hostname: "", service: "" }])}
                    disabled={busy}
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" /> Add rule
                  </Button>
                </div>
                {rows.map((r, i) => (
                  <div key={i} className="comp-cloudflare-tunnels__ingress-row flex items-center gap-2">
                    <Input
                      value={r.hostname ?? ""}
                      placeholder="app.example.com"
                      onChange={(e) => setRows((rr) => rr.map((x, j) => (j === i ? { ...x, hostname: e.target.value } : x)))}
                    />
                    <Input
                      value={r.service ?? ""}
                      placeholder="http://localhost:3000"
                      onChange={(e) => setRows((rr) => rr.map((x, j) => (j === i ? { ...x, service: e.target.value } : x)))}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setRows((rr) => rr.filter((_, j) => j !== i))}
                      disabled={busy}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
                <div className="comp-cloudflare-tunnels__catchall flex items-center gap-2">
                  <span className="w-[200px] opacity-70">Catch-all service</span>
                  <Input value={catchAll} onChange={(e) => setCatchAll(e.target.value)} placeholder="http_status:404" />
                </div>
              </div>
            </div>
          )}
        </div>

        {createModal && (
          <NamePromptModal
            title="New tunnel"
            label="Name"
            placeholder="office"
            busy={busy}
            onClose={() => setCreateModal(false)}
            onSubmit={(name) =>
              void runAction(async () => {
                await call(`${T}.createTunnel`, { name });
                setCreateModal(false);
                await loadTunnels();
              })
            }
          />
        )}

        {confirm && (
          <ConfirmModal
            title={confirm.title}
            message={confirm.message}
            busy={busy}
            onClose={() => setConfirm(null)}
            onConfirm={() => {
              const run = confirm.run;
              setConfirm(null);
              void runAction(run);
            }}
          />
        )}
      </div>
    </CapabilityGate>
  );
}
