// Zones, and the DNS records of one zone. A zone's development mode and cache purge are in its
// drawer and above its records.

import { useCallback, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { Eraser, Globe, ListTree, Waypoints } from "lucide-react";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfDetails, CfFacts, CfSection, DeleteButton, EditButton } from "../../cloudflare/components/CfDrawer.js";
import { CfCrumb, CfError, CfPageBar } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { formatDate, numberColumn, pickColumn, statusCell, textColumn } from "../../cloudflare/components/columns.js";
import { useCfList } from "../../cloudflare/components/useCfData.js";
import { useAsyncAction, useCfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraftGuard, type DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import type { CfDnsRecord, CfZone } from "../../cloudflare/lib/types.js";
import DnsRecordForm, { type DnsRecordFormInput } from "./DnsRecordForm.js";

const DNS = "@rightplace/cloudflare-dns";
const BEM = "comp-cloudflare-dns";

const proxyLabel = (r: CfDnsRecord) => (r.proxied ? "proxied" : "DNS only");
const ttlLabel = (ttl: number) => (ttl === 1 ? "auto" : String(ttl));
const devModeLabel = (z: CfZone) => (z.development_mode > 0 ? "on" : "off");

export default function DnsPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const clearError = useCallback(() => setError(null), [setError]);
  const { draft, discardModal } = useDraftGuard();

  const [opened, setOpened] = useState<CfZone | null>(null);
  const [purging, setPurging] = useState<CfZone | null>(null);

  const loadZones = useMemo(() => () => call<CfZone[]>(`${DNS}.listZones`), [call]);
  const zones = useCfList(ctx, loadZones, !opened);
  const zoneId = opened?.id;
  const loadRecords = useMemo(
    () => (zoneId ? () => call<CfDnsRecord[]>(`${DNS}.listDnsRecords`, { zoneId }) : null),
    [call, zoneId],
  );
  const records = useCfList(ctx, loadRecords);
  const zone = opened && (zones.rows.find((z) => z.id === opened.id) ?? opened);

  const go = (move: () => void) => draft.guard(() => { clearError(); move(); });

  const toggleDevMode = (z: CfZone) =>
    runAction(async () => {
      const next = z.development_mode > 0 ? "off" : "on";
      await call(`${DNS}.updateZoneSetting`, { zoneId: z.id, settingId: "development_mode", value: next });
      const fresh = await call<CfZone>(`${DNS}.getZone`, { zoneId: z.id });
      zones.replace((row) => row.id === z.id, fresh);
      setOpened((now) => (now?.id === z.id ? fresh : now));
    });

  const zoneActions = (z: CfZone) => (
    <>
      <Button variant="ghost" size="sm" className={`${BEM}__dev-mode`} onClick={() => void toggleDevMode(z)} disabled={busy}>
        Dev mode: {devModeLabel(z)}
      </Button>
      <Button variant="ghost" size="sm" className={`${BEM}__purge`} onClick={() => setPurging(z)} disabled={busy}>
        <Eraser className="mr-1 h-3.5 w-3.5" /> Purge
      </Button>
    </>
  );

  const zoneColumns = useMemo(
    () => [
      textColumn<CfZone>("name", "Zone", (z) => z.name, { width: 300, minWidth: 160 }),
      pickColumn("status", "Status", zones.rows, (z) => z.status, { cell: statusCell }),
      pickColumn("type", "Type", zones.rows, (z) => z.type),
      pickColumn("dev", "Dev mode", zones.rows, devModeLabel),
    ],
    [zones.rows],
  );
  const recordColumns = useMemo(
    () => [
      textColumn<CfDnsRecord>("name", "Name", (r) => r.name, { width: 280, minWidth: 160 }),
      pickColumn("type", "Type", records.rows, (r) => r.type, { width: 90 }),
      textColumn<CfDnsRecord>("content", "Content", (r) => r.content, { width: 320 }),
      pickColumn("proxied", "Proxy", records.rows, proxyLabel, { width: 110 }),
      numberColumn<CfDnsRecord>("ttl", "TTL", (r) => r.ttl, { cell: ({ value }) => ttlLabel(Number(value)) }),
    ],
    [records.rows],
  );

  return (
    <CapabilityGate ctx={ctx} area="dns" label="DNS">
      <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
        <CfPageBar bem={BEM}>
          {zone ? (
            <CfCrumb bem={BEM} back="Zones" title={zone.name} note={zone.status} onBack={() => go(() => setOpened(null))}>
              {zoneActions(zone)}
            </CfCrumb>
          ) : (
            <span className="font-medium">Zones</span>
          )}
        </CfPageBar>
        <CfError>{error ?? (zone ? records.error : zones.error)}</CfError>

        <div className={`${BEM}__content min-h-0 flex-1`}>
          {!zone ? (
            <CfRecordsView<CfZone>
              ctx={ctx}
              bem={`${BEM}__zones`}
              rpType="cloudflare.zone"
              resourceId={resourceId}
              storageKey="table:zones"
              viewLabel="All zones"
              icon={Globe}
              list={zones}
              rowKey="id"
              rowLabel={(z) => z.name}
              columns={zoneColumns}
              emptyText="No zones. Press Refresh, or check the token's Zone:Read permission."
              busy={busy}
              runAction={runAction}
              draft={draft}
              clearError={clearError}
              onRefresh={() => void zones.reload(() => call(`${DNS}.syncZones`))}
              child={{ label: "Records", open: (z) => go(() => setOpened(z)) }}
              renderDetail={(z) => (
                <CfDetails>
                  <CfSection>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" className={`${BEM}__open-records gap-1.5`} onClick={() => go(() => setOpened(z))}>
                        <ListTree size={14} /> DNS records
                      </Button>
                      {zoneActions(z)}
                    </div>
                  </CfSection>
                  <CfSection title="Zone">
                    <CfFacts
                      facts={[
                        ["Status", z.status],
                        ["Type", z.type],
                        ["Paused", z.paused ? "yes" : "no"],
                        ["Dev mode", devModeLabel(z)],
                        ["Name servers", z.name_servers?.join("\n")],
                        ["Account", z.account?.name],
                        ["Zone ID", z.id],
                      ]}
                    />
                  </CfSection>
                </CfDetails>
              )}
            />
          ) : (
            <CfRecordsView<CfDnsRecord>
              ctx={ctx}
              bem={`${BEM}__records`}
              rpType="cloudflare.dns-record"
              resourceId={resourceId}
              storageKey={`table:records:${zone.id}`}
              viewLabel="All records"
              icon={Waypoints}
              list={records}
              rowKey="id"
              rowLabel={(r) => `${r.type} ${r.name}`}
              columns={recordColumns}
              emptyText="No DNS records in this zone."
              busy={busy}
              runAction={runAction}
              draft={draft}
              clearError={clearError}
              onRefresh={() => void records.reload(() => call(`${DNS}.syncDnsRecords`, { zoneId: zone.id }))}
              add={{
                label: "Add record",
                title: "Add DNS record",
                render: (done) => (
                  <DnsRecordForm
                    draft={draft}
                    onDone={done}
                    onSubmit={async (input) => {
                      await call(`${DNS}.createDnsRecord`, { zoneId: zone.id, ...input });
                      await records.reload();
                    }}
                  />
                ),
              }}
              remove={(r) => ({
                title: "Delete DNS record",
                message: `Delete ${r.type} record ${r.name}? This can break live traffic.`,
                run: async () => {
                  await call(`${DNS}.deleteDnsRecord`, { zoneId: zone.id, recordId: r.id });
                  await records.reload();
                },
              })}
              renderDetail={(r, { askRemove }) => (
                <RecordDetail
                  record={r}
                  busy={busy}
                  draft={draft}
                  onRemove={askRemove}
                  onSave={async (input) => {
                    await call(`${DNS}.updateDnsRecord`, { zoneId: zone.id, recordId: r.id, ...input });
                    await records.reload();
                  }}
                />
              )}
            />
          )}
        </div>

        {purging && (
          <ConfirmModal
            title="Purge cache"
            message={`Purge the ENTIRE cache for ${purging.name}? This can briefly reduce cache hit rates.`}
            confirmLabel="Confirm"
            busy={busy}
            onClose={() => setPurging(null)}
            onConfirm={() => {
              setPurging(null);
              void runAction(async () => {
                await call(`${DNS}.purgeCache`, { zoneId: purging.id });
              });
            }}
          />
        )}
        {discardModal}
      </div>
    </CapabilityGate>
  );
}

function RecordDetail({ record, busy, draft, onSave, onRemove }: {
  record: CfDnsRecord;
  busy: boolean;
  draft: DraftGuard;
  onSave: (input: DnsRecordFormInput) => Promise<void>;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) return <DnsRecordForm record={record} draft={draft} onDone={() => setEditing(false)} onSubmit={onSave} />;
  return (
    <CfDetails>
      <CfSection
        title="Record"
        actions={
          <>
            <EditButton disabled={busy} onClick={() => setEditing(true)} />
            <DeleteButton disabled={busy} onClick={onRemove} />
          </>
        }
      >
        <CfFacts
          facts={[
            ["Type", record.type],
            ["Name", record.name],
            ["Content", record.content],
            ["Proxy", proxyLabel(record)],
            ["TTL", ttlLabel(record.ttl)],
            ["Priority", record.priority],
            ["Comment", record.comment],
            ["Modified", formatDate(record.modified_on)],
          ]}
        />
      </CfSection>
    </CfDetails>
  );
}
