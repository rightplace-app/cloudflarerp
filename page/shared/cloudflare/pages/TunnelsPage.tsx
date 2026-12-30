// Tunnels. The drawer shows a tunnel's live connectors, gives it public addresses and edits its ingress rules.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input } from "@rightplace/ui";
import { Plus, Stethoscope, Trash2, Waypoints } from "lucide-react";
import { CfLinesSkeleton } from "../../cloudflare/components/CfSkeleton.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfChangedElsewhere, CfDetails, CfFacts, CfMiniList, CfNameForm, CfSection, DeleteButton } from "../../cloudflare/components/CfDrawer.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { CfError, CfPageBar } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { dateColumn, formatDate, pickColumn, statusCell, textColumn } from "../../cloudflare/components/columns.js";
import { useCfDetail, useCfList } from "../../cloudflare/components/useCfData.js";
import { useAsyncAction, useCfMethods, type CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraft, useDraftGuard, type DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import { cfErrorMessage } from "../../cloudflare/lib/formatError.js";
import type { CfTunnel, CfTunnelConnection } from "../../cloudflare/lib/types.js";
import { configToSave, splitIngress, type IngressRule, type TunnelConfig } from "../../cloudflare/lib/tunnel-config.js";

const T = "@rightplace/cloudflare-tunnels";
const BEM = "comp-cloudflare-tunnels";
const NOT_FOUND = "http_status:404";

const statusOf = (t: CfTunnel) => t.status ?? "inactive";

export default function TunnelsPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const clearError = useCallback(() => setError(null), [setError]);
  const { draft, discardModal } = useDraftGuard();

  const loadTunnels = useMemo(() => () => call<CfTunnel[]>(`${T}.listTunnels`), [call]);
  const tunnels = useCfList(ctx, loadTunnels);

  const columns = useMemo(
    () => [
      textColumn<CfTunnel>("name", "Tunnel", (t) => t.name, { width: 280, minWidth: 160 }),
      pickColumn("status", "Status", tunnels.rows, statusOf, { cell: statusCell }),
      dateColumn<CfTunnel>("created", "Created", (t) => t.created_at),
    ],
    [tunnels.rows],
  );

  return (
    <CapabilityGate ctx={ctx} area="tunnels" label="Tunnels">
      <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
        <CfPageBar bem={BEM}>
          <span className="font-medium">Tunnels</span>
        </CfPageBar>
        <CfError>{error ?? tunnels.error}</CfError>
        <div className={`${BEM}__content min-h-0 flex-1`}>
          <CfRecordsView<CfTunnel>
            ctx={ctx}
            bem={`${BEM}__list`}
            rpType="cloudflare.tunnel"
            resourceId={resourceId}
            storageKey="table:tunnels"
            viewLabel="All tunnels"
            icon={Waypoints}
            list={tunnels}
            rowKey="id"
            rowLabel={(t) => t.name}
            columns={columns}
            emptyText="No tunnels."
            busy={busy}
            runAction={runAction}
            draft={draft}
            clearError={clearError}
            onRefresh={() => void tunnels.reload()}
            add={{
              label: "New tunnel",
              title: "New tunnel",
              render: (done) => (
                <CfNameForm
                  label="Name"
                  placeholder="office"
                  draft={draft}
                  onDone={done}
                  onSubmit={async (name) => {
                    await call(`${T}.createTunnel`, { name });
                    await tunnels.reload();
                  }}
                />
              ),
            }}
            remove={(t) => ({
              title: "Delete tunnel",
              message: `Delete tunnel ${t.name}? Connectors will lose their route.`,
              run: async () => {
                await call(`${T}.deleteTunnel`, { tunnelId: t.id });
                await tunnels.reload();
              },
            })}
            renderDetail={(t, { askRemove }) => (
              <TunnelDetail ctx={ctx} call={call} resourceId={resourceId} tunnel={t} busy={busy} draft={draft} onRemove={askRemove} />
            )}
          />
        </div>
        {discardModal}
      </div>
    </CapabilityGate>
  );
}

function TunnelDetail({ ctx, call, resourceId, tunnel, busy, draft, onRemove }: {
  ctx: AppletCtx;
  call: CfMethods["call"];
  resourceId: string;
  tunnel: CfTunnel;
  busy: boolean;
  draft: DraftGuard;
  onRemove: () => void;
}) {
  const live = useCfDetail(ctx, () => call<CfTunnel & { connections?: CfTunnelConnection[] }>(`${T}.getTunnel`, { tunnelId: tunnel.id }));
  const shown = live.data ?? tunnel;
  // Cloudflare gives each connector with its connections inside.
  const connections = (live.data?.connections ?? []).flatMap((c) => c.conns ?? [c]);

  return (
    <CfDetails>
      <CfSection title="Tunnel" actions={<DeleteButton disabled={busy} onClick={onRemove} />}>
        <CfFacts facts={[["Status", statusCell({ value: statusOf(shown) })], ["Created", formatDate(shown.created_at)], ["Tunnel ID", shown.id]]} />
      </CfSection>
      <CfSection title="Connectors">
        {live.error && <p role="alert" className="text-destructive">{live.error}</p>}
        {!live.ready && !live.error && <CfLinesSkeleton label="Loading connectors" lines={2} />}
        {live.ready && (
          <CfMiniList bem={`${BEM}__connectors`} emptyText="No active connectors (no cloudflared running for this tunnel).">
            {connections.map((c) => {
              const id = c.id ?? `${c.colo_name}-${c.opened_at}`;
              return (
                <li
                  key={id}
                  className={`${BEM}__connector py-1.5`}
                  data-rp-id={id}
                  data-rp-type="cloudflare.tunnel-connector"
                  data-rp-label={c.colo_name ?? "connector"}
                  data-rp-source={resourceId}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{c.colo_name ?? "connector"}</span>
                    <span className="opacity-70">{c.is_pending_reconnect ? "reconnecting" : "connected"}</span>
                  </div>
                  <div className="select-text break-words opacity-70">{[c.origin_ip, formatDate(c.opened_at)].filter(Boolean).join(" · ")}</div>
                </li>
              );
            })}
          </CfMiniList>
        )}
      </CfSection>
      <IngressEditor ctx={ctx} call={call} tunnelId={tunnel.id} draft={draft} />
    </CfDetails>
  );
}

function IngressEditor({ ctx, call, tunnelId, draft }: { ctx: AppletCtx; call: CfMethods["call"]; tunnelId: string; draft: DraftGuard }) {
  // The config as read. Without it nothing is saved: saving would replace rules nobody has seen.
  const [loaded, setLoaded] = useState<TunnelConfig | null>(null);
  const [rows, setRows] = useState<IngressRule[]>([]);
  const [catchAll, setCatchAll] = useState(NOT_FOUND);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const before = loaded && splitIngress(loaded);
  const dirty = !!before && (JSON.stringify(rows) !== JSON.stringify(before.rules) || catchAll !== (before.catchAll?.service ?? NOT_FOUND));
  useDraft(draft, dirty, saving);
  const read = useCfDetail(
    ctx,
    async () => (await call<{ config?: TunnelConfig | null } | null>(`${T}.getTunnelConfig`, { tunnelId }))?.config ?? {},
    dirty || saving,
  );

  const show = (config: TunnelConfig) => {
    const { rules, catchAll: last } = splitIngress(config);
    setLoaded(config);
    setRows(rules);
    setCatchAll(last?.service ?? NOT_FOUND);
  };
  useEffect(() => {
    if (read.data) show(read.data);
  }, [read.data]);

  const save = async () => {
    if (!loaded || saving) return;
    setSaving(true);
    setError(null);
    try {
      const config = configToSave(loaded, rows, catchAll);
      await call(`${T}.updateTunnelConfig`, { tunnelId, config });
      show(config);
      read.replace(config);
    } catch (e) {
      setError(cfErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  // One form at a time: each would replace what the other is changing.
  const [adding, setAdding] = useState(false);
  const change = (index: number, patch: Partial<IngressRule>) => setRows((all) => all.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  const still = saving || adding;
  const locked = still || !loaded;

  return (
    <>
    <CfSection
      title="Public address"
      actions={!adding && (
        <Button variant="ghost" size="sm" className={`${BEM}__add-address`} onClick={() => setAdding(true)} disabled={locked || dirty} title={dirty ? "Save or cancel the changed rules first" : undefined}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add address
        </Button>
      )}
    >
      {adding ? (
        <AddressForm call={call} tunnelId={tunnelId} draft={draft} onSaved={() => void read.reload()} onDone={() => setAdding(false)} />
      ) : (
        <p className="opacity-70">Makes an app on the connector's computer open under a name of your domain. The rule and the DNS record are saved together.</p>
      )}
    </CfSection>
    <CfSection
      title="Ingress rules"
      actions={
        <Button variant="ghost" size="sm" className={`${BEM}__add-rule`} onClick={() => setRows((all) => [...all, { hostname: "", service: "" }])} disabled={locked}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add rule
        </Button>
      }
    >
      {read.error && !loaded && <p role="alert" className="text-destructive">{read.error}</p>}
      {!loaded && !read.error && <CfLinesSkeleton label="Loading rules" />}
      {loaded && (
        <>
          {rows.map((rule, i) => (
            <div key={i} className={`${BEM}__ingress-row flex items-start gap-2 rounded-md bg-foreground/[0.03] p-2`}>
              <div className="min-w-0 flex-1 space-y-1.5">
                <Input aria-label="Hostname" value={rule.hostname ?? ""} placeholder="app.example.com" disabled={still} onChange={(e) => change(i, { hostname: e.target.value })} />
                <Input aria-label="Service" value={rule.service ?? ""} placeholder="http://localhost:3000" disabled={still} onChange={(e) => change(i, { service: e.target.value })} />
                {rule.path && <p className="break-words opacity-70">Path: {rule.path}</p>}
                {rule.hostname && before?.rules.some((saved) => saved.hostname === rule.hostname) && <AddressCheck key={rule.hostname} call={call} hostname={rule.hostname} />}
              </div>
              <Button variant="ghost" size="sm" aria-label="Remove rule" title="Remove rule" onClick={() => setRows((all) => all.filter((_, j) => j !== i))} disabled={still}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <div className={`${BEM}__catchall space-y-1.5`}>
            <span className="opacity-70">Catch-all service</span>
            <Input aria-label="Catch-all service" value={catchAll} onChange={(e) => setCatchAll(e.target.value)} placeholder={NOT_FOUND} disabled={still} />
          </div>
          {error && <p role="alert" className="break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
          {read.changedElsewhere && !saving && <CfChangedElsewhere what="rules" />}
          <div className="flex gap-2">
            {dirty && (
              <Button variant="outline" size="lg" className="flex-1" onClick={() => { setError(null); show(loaded); }} disabled={still}>Cancel</Button>
            )}
            <Button size="lg" className={`${BEM}__save-config flex-1`} onClick={() => void save()} disabled={locked}>
              {saving ? "Saving..." : "Save config"}
            </Button>
          </div>
        </>
      )}
    </CfSection>
    </>
  );
}

interface SavedAddress { saved: boolean; says: string; inTheWay?: string[] }

function AddressForm({ call, tunnelId, draft, onSaved, onDone }: { call: CfMethods["call"]; tunnelId: string; draft: DraftGuard; onSaved: () => void; onDone: () => void }) {
  const [hostname, setHostname] = useState("");
  const [service, setService] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What answers at the name now: replaced only after the person said so. */
  const [inTheWay, setInTheWay] = useState<string[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  useDraft(draft, !said && !!(hostname || service), saving);

  const save = async (replaceDns: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setInTheWay(null);
    try {
      const answer = await call<SavedAddress>(`${T}.saveTunnelAddress`, { tunnelId, hostname: hostname.trim(), service: service.trim(), ...(replaceDns && { replaceDns }) });
      if (answer.saved) {
        setSaid(answer.says);
        onSaved();
      } else setInTheWay(answer.inTheWay ?? []);
    } catch (e) {
      setError(cfErrorMessage(e));
      // The rule may be saved although its record is not.
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  if (said) {
    return (
      <div className={`${BEM}__address-saved space-y-2`}>
        <p role="status" className="select-text break-words">{said}</p>
        <Button variant="outline" size="lg" className="w-full" onClick={onDone}>Done</Button>
      </div>
    );
  }
  return (
    <form className={`${BEM}__address-form space-y-2`} onSubmit={(event) => { event.preventDefault(); if (hostname.trim() && service.trim()) void save(false); }}>
      <Input aria-label="Public address" autoFocus value={hostname} placeholder="app.example.com" disabled={saving} onChange={(e) => setHostname(e.target.value)} />
      <Input aria-label="App address" value={service} placeholder="http://localhost:3000" disabled={saving} onChange={(e) => setService(e.target.value)} />
      <p className="opacity-70">Everybody who knows the address can open the app, unless an Access application protects it.</p>
      {error && <p role="alert" className="break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="lg" className="flex-1" onClick={onDone} disabled={saving}>Cancel</Button>
        <Button type="submit" size="lg" className="flex-1" disabled={saving || !hostname.trim() || !service.trim()}>{saving ? "Saving..." : "Save address"}</Button>
      </div>
      {inTheWay && (
        <ConfirmModal
          title="Replace the DNS record"
          message={`${hostname.trim()} already leads somewhere else: ${inTheWay.join("; ")}. What answers there now is then no longer reached.`}
          confirmLabel="Replace"
          busy={saving}
          onClose={() => setInTheWay(null)}
          onConfirm={() => void save(true)}
        />
      )}
    </form>
  );
}

/** Follows the address at Cloudflare and says the first thing that is wrong. */
function AddressCheck({ call, hostname }: { call: CfMethods["call"]; hostname: string }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean | null; says: string } | null>(null);
  const check = async () => {
    setBusy(true);
    try {
      setAnswer(await call(`${T}.checkTunnelAddress`, { hostname }));
    } catch (e) {
      setAnswer({ ok: null, says: cfErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${BEM}__check space-y-1`}>
      <Button variant="ghost" size="sm" aria-label={`Check ${hostname}`} disabled={busy} onClick={() => void check()}>
        <Stethoscope className="mr-1 h-3.5 w-3.5" /> {busy ? "Checking..." : "Does it open?"}
      </Button>
      {answer && <p role="status" className={`select-text break-words px-2 ${answer.ok === false ? "text-destructive" : "opacity-70"}`}>{answer.says}</p>}
    </div>
  );
}
