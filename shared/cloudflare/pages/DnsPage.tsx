// Zones list → zone detail (records table + settings + purge/dev-mode).

import { useCallback, useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { ArrowLeft, Eraser, Plus, RefreshCw } from "lucide-react";
import { CfTable } from "@shared/cloudflare/components/CfTable.js";
import { CapabilityGate } from "@shared/cloudflare/components/CapabilityGate.js";
import { ConfirmModal } from "@shared/cloudflare/components/ConfirmModal.js";
import { useAsyncAction, useCfMethods } from "@shared/cloudflare/components/useCfMethods.js";
import type { CfDnsRecord, CfZone } from "@shared/cloudflare/lib/types.js";
import DnsRecordModal, { type DnsRecordFormInput } from "./DnsRecordModal.js";

const DNS = "@rightplace/cloudflare-dns";

export default function DnsPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, runAction } = useAsyncAction();

  const [zones, setZones] = useState<CfZone[]>([]);
  const [zone, setZone] = useState<CfZone | null>(null);
  const [records, setRecords] = useState<CfDnsRecord[]>([]);
  const [modal, setModal] = useState<{ open: boolean; record?: CfDnsRecord }>({ open: false });
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);

  const loadZones = useCallback(
    (sync = false) =>
      runAction(async () => {
        if (sync) await call(`${DNS}.syncZones`);
        setZones(await call<CfZone[]>(`${DNS}.listZones`));
      }),
    [call, runAction],
  );

  const loadRecords = useCallback(
    (zoneId: string, sync = false) =>
      runAction(async () => {
        if (sync) await call(`${DNS}.syncDnsRecords`, { zoneId });
        setRecords(await call<CfDnsRecord[]>(`${DNS}.listDnsRecords`, { zoneId }));
      }),
    [call, runAction],
  );

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  const openZone = (z: CfZone) => {
    setZone(z);
    setRecords([]);
    void loadRecords(z.id);
  };

  const handlePurge = () => {
    if (!zone) return;
    setConfirm({
      title: "Purge cache",
      message: `Purge the ENTIRE cache for ${zone.name}? This can briefly reduce cache hit rates.`,
      run: async () => {
        await call(`${DNS}.purgeCache`, { zoneId: zone.id });
      },
    });
  };

  const handleDevMode = (z: CfZone) =>
    runAction(async () => {
      const next = z.development_mode > 0 ? "off" : "on";
      await call(`${DNS}.updateZoneSetting`, { zoneId: z.id, settingId: "development_mode", value: next });
      const fresh = await call<CfZone>(`${DNS}.getZone`, { zoneId: z.id });
      setZone(fresh);
    });

  const handleDeleteRecord = (r: CfDnsRecord) => {
    if (!zone) return;
    setConfirm({
      title: "Delete DNS record",
      message: `Delete ${r.type} record ${r.name}? This can break live traffic.`,
      run: async () => {
        await call(`${DNS}.deleteDnsRecord`, { zoneId: zone.id, recordId: r.id });
        await loadRecords(zone.id);
      },
    });
  };

  const submitRecord = (input: DnsRecordFormInput) =>
    runAction(async () => {
      if (!zone) return;
      if (modal.record) {
        await call(`${DNS}.updateDnsRecord`, { zoneId: zone.id, recordId: modal.record.id, ...input });
      } else {
        await call(`${DNS}.createDnsRecord`, { zoneId: zone.id, ...input });
      }
      setModal({ open: false });
      await loadRecords(zone.id);
    });

  return (
    <CapabilityGate ctx={ctx} area="dns" label="DNS">
      <div className="comp-cloudflare-dns flex h-full flex-col overflow-hidden">
        <div
          className="comp-cloudflare-dns__toolbar flex items-center gap-2 border-b px-3"
          style={{ height: "var(--toolbar-height)" }}
        >
          {zone ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setZone(null)}>
                <ArrowLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="font-medium">{zone.name}</span>
              <span className="opacity-70">{zone.status}</span>
              <div className="flex-1" />
              <Button variant="ghost" size="sm" onClick={() => void handleDevMode(zone)} disabled={busy}>
                Dev mode: {zone.development_mode > 0 ? "on" : "off"}
              </Button>
              <Button variant="ghost" size="sm" onClick={handlePurge} disabled={busy}>
                <Eraser className="mr-1 h-3.5 w-3.5" /> Purge
              </Button>
              <Button size="sm" onClick={() => setModal({ open: true })} disabled={busy}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add record
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void loadRecords(zone.id, true)} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </>
          ) : (
            <>
              <span className="font-medium">Zones</span>
              <div className="flex-1" />
              <Button variant="ghost" size="sm" onClick={() => void loadZones(true)} disabled={busy}>
                <RefreshCw className="mr-1 h-3.5 w-3.5" /> Sync
              </Button>
            </>
          )}
        </div>

        {error && <p className="mx-3 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}

        <div className="comp-cloudflare-dns__content min-h-0 flex-1 overflow-auto">
          {!zone ? (
            <CfTable<CfZone>
              bem="comp-cloudflare-dns__zones"
              rpType="cloudflare.zone"
              resourceId={resourceId}
              rows={zones}
              rowId={(z) => z.id}
              rowLabel={(z) => z.name}
              onRowClick={openZone}
              emptyText="No zones — press Sync, or check the token's Zone:Read permission."
              columns={[
                { key: "name", label: "Zone", render: (z) => <span className="font-medium">{z.name}</span> },
                { key: "status", label: "Status", render: (z) => z.status },
                { key: "type", label: "Type", render: (z) => z.type },
                { key: "dev", label: "Dev mode", render: (z) => (z.development_mode > 0 ? "on" : "off") },
              ]}
            />
          ) : (
            <CfTable<CfDnsRecord>
              bem="comp-cloudflare-dns__records"
              rpType="cloudflare.dns-record"
              resourceId={resourceId}
              rows={records}
              rowId={(r) => r.id}
              rowLabel={(r) => `${r.type} ${r.name}`}
              onRowClick={(r) => setModal({ open: true, record: r })}
              emptyText="No DNS records in this zone."
              columns={[
                { key: "type", label: "Type", width: "80px", render: (r) => r.type },
                { key: "name", label: "Name", render: (r) => <span className="font-medium">{r.name}</span> },
                { key: "content", label: "Content", render: (r) => r.content },
                { key: "proxied", label: "Proxy", width: "90px", render: (r) => (r.proxied ? "proxied" : "DNS only") },
                { key: "ttl", label: "TTL", width: "70px", render: (r) => (r.ttl === 1 ? "auto" : String(r.ttl)) },
              ]}
              actions={(r) => (
                <Button variant="ghost" size="sm" onClick={() => handleDeleteRecord(r)} disabled={busy}>
                  Delete
                </Button>
              )}
            />
          )}
        </div>

        {zone && modal.open && (
          <DnsRecordModal
            record={modal.record}
            busy={busy}
            onClose={() => setModal({ open: false })}
            onSubmit={submitRecord}
          />
        )}

        {confirm && (
          <ConfirmModal
            title={confirm.title}
            message={confirm.message}
            confirmLabel="Confirm"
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
