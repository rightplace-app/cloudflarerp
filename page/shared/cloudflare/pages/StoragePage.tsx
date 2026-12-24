// Four sections behind a toggle: R2 | D1 | KV | Hyperdrive.
// D1 opens the full db-table editor (table browser + SQL console) via the
// shared SQLite-over-runSql adapter; KV opens a key browser.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { ArrowLeft, Plus, RefreshCw } from "lucide-react";
import { DbTable, createSqliteRunnerAdapter } from "@rightplace/db-table";
import type { DbAdapter } from "@rightplace/db-table";
import { CfTable } from "../../cloudflare/components/CfTable.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { NamePromptModal } from "../../cloudflare/components/NamePromptModal.js";
import { useAsyncAction, useCfMethods } from "../../cloudflare/components/useCfMethods.js";
import type {
  CfCapabilityArea,
  CfD1Database,
  CfHyperdriveConfig,
  CfKvKey,
  CfKvNamespace,
  CfR2Bucket,
} from "../../cloudflare/lib/types.js";

const ST = "@rightplace/cloudflare-storage";

type Section = "r2" | "d1" | "kv" | "hyperdrive";
const SECTIONS: Array<{ id: Section; label: string; area: CfCapabilityArea }> = [
  { id: "r2", label: "R2", area: "r2" },
  { id: "d1", label: "D1", area: "d1" },
  { id: "kv", label: "KV", area: "kv" },
  { id: "hyperdrive", label: "Hyperdrive", area: "hyperdrive" },
];

export default function StoragePage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, runAction } = useAsyncAction();
  const [section, setSection] = useState<Section>("r2");

  const [buckets, setBuckets] = useState<CfR2Bucket[]>([]);
  const [databases, setDatabases] = useState<CfD1Database[]>([]);
  const [namespaces, setNamespaces] = useState<CfKvNamespace[]>([]);
  const [configs, setConfigs] = useState<CfHyperdriveConfig[]>([]);
  const [createModal, setCreateModal] = useState(false);
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);

  const [d1Db, setD1Db] = useState<CfD1Database | null>(null);

  const [kvNs, setKvNs] = useState<CfKvNamespace | null>(null);
  const [kvKeys, setKvKeys] = useState<CfKvKey[]>([]);
  const [kvSelected, setKvSelected] = useState<string | null>(null);
  const [kvValue, setKvValue] = useState("");
  // Whether the value in the box is the selected key's. Only then may it be saved.
  const [kvLoaded, setKvLoaded] = useState(false);
  // What was opened last. An answer for anything else is dropped, so nothing shows or is saved under another name.
  const kvOpenedNs = useRef("");
  const kvOpenedKey = useRef("");

  const load = useCallback(
    (s: Section) =>
      runAction(async () => {
        if (s === "r2") setBuckets(await call<CfR2Bucket[]>(`${ST}.listBuckets`));
        if (s === "d1") setDatabases(await call<CfD1Database[]>(`${ST}.listD1Databases`));
        if (s === "kv") setNamespaces(await call<CfKvNamespace[]>(`${ST}.listKvNamespaces`));
        if (s === "hyperdrive") setConfigs(await call<CfHyperdriveConfig[]>(`${ST}.listHyperdriveConfigs`));
      }),
    [call, runAction],
  );

  useEffect(() => {
    void load(section);
  }, [load, section]);

  const askDelete = (label: string, fn: () => Promise<void>) =>
    setConfirm({
      title: `Delete ${label}`,
      message: `Delete ${label}? This cannot be undone.`,
      run: async () => {
        await fn();
        await load(section);
      },
    });

  const handleCreate = (name: string) =>
    runAction(async () => {
      if (section === "r2") await call(`${ST}.createBucket`, { name });
      if (section === "d1") await call(`${ST}.createD1Database`, { name });
      if (section === "kv") await call(`${ST}.createKvNamespace`, { title: name });
      setCreateModal(false);
      await load(section);
    });

  // D1 editor adapter — SQLite-over-runSql via the queryD1 method.
  const d1Adapter = useMemo<DbAdapter | null>(() => {
    if (!d1Db) return null;
    return createSqliteRunnerAdapter({
      displayName: `D1: ${d1Db.name}`,
      engine: "d1",
      runSql: async (sql) => {
        const res = await call<{ columns: string[]; rows: Record<string, unknown>[]; rowsAffected: number }>(
          `${ST}.queryD1`,
          { databaseId: d1Db.uuid, sql },
        );
        return { columns: res.columns, rows: res.rows as never, rowsAffected: res.rowsAffected };
      },
    });
  }, [d1Db, call]);

  const openKvKey = (key: string) =>
    runAction(async () => {
      if (!kvNs) return;
      const wanted = `${kvNs.id}\n${key}`;
      kvOpenedKey.current = wanted;
      setKvSelected(key);
      setKvValue("");
      setKvLoaded(false);
      const res = await call<{ value: string }>(`${ST}.getKvValue`, { namespaceId: kvNs.id, key });
      if (kvOpenedKey.current !== wanted) return;
      setKvValue(res.value);
      setKvLoaded(true);
    });

  const loadKvKeys = (ns: CfKvNamespace) =>
    runAction(async () => {
      kvOpenedNs.current = ns.id;
      kvOpenedKey.current = "";
      setKvNs(ns);
      setKvKeys([]);
      setKvSelected(null);
      setKvValue("");
      setKvLoaded(false);
      const res = await call<{ keys: CfKvKey[] }>(`${ST}.listKvKeys`, { namespaceId: ns.id });
      if (kvOpenedNs.current === ns.id) setKvKeys(res.keys);
    });

  const activeArea = SECTIONS.find((s) => s.id === section)!.area;
  const inDetail = (section === "d1" && d1Db) || (section === "kv" && kvNs);

  return (
    <div className="comp-cloudflare-storage flex h-full flex-col overflow-hidden">
      <div
        className="comp-cloudflare-storage__toolbar flex items-center gap-1 border-b px-3"
        style={{ height: "var(--toolbar-height)" }}
      >
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className={`comp-cloudflare-storage__section-tab rounded px-2 py-1 ${section === s.id ? "bg-muted font-medium" : "opacity-70"}`}
            onClick={() => {
              setSection(s.id);
              setD1Db(null);
              setKvNs(null);
            }}
          >
            {s.label}
          </button>
        ))}
        <div className="flex-1" />
        {section !== "hyperdrive" && !inDetail && (
          <Button size="sm" onClick={() => setCreateModal(true)} disabled={busy}>
            <Plus className="mr-1 h-3.5 w-3.5" /> New
          </Button>
        )}
        {!inDetail && (
          <Button variant="ghost" size="sm" onClick={() => void load(section)} disabled={busy}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      {error && <p className="mx-3 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}

      <div className="comp-cloudflare-storage__content min-h-0 flex-1 overflow-hidden">
        <CapabilityGate ctx={ctx} area={activeArea} label={SECTIONS.find((s) => s.id === section)!.label}>
          {section === "r2" && (
            <div className="h-full overflow-auto">
              <CfTable<CfR2Bucket>
                bem="comp-cloudflare-storage__buckets"
                rpType="cloudflare.bucket"
                resourceId={resourceId}
                rows={buckets}
                rowId={(b) => b.name}
                rowLabel={(b) => b.name}
                emptyText="No R2 buckets. Object upload/download needs S3 keys (coming later); this view manages buckets."
                columns={[
                  { key: "name", label: "Bucket", render: (b) => <span className="font-medium">{b.name}</span> },
                  { key: "created", label: "Created", render: (b) => b.creation_date },
                  { key: "location", label: "Location", render: (b) => b.location ?? "auto" },
                ]}
                actions={(b) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => askDelete(`bucket ${b.name}`, async () => { await call(`${ST}.deleteBucket`, { name: b.name }); })}
                  >
                    Delete
                  </Button>
                )}
              />
            </div>
          )}

          {section === "d1" && !d1Db && (
            <div className="h-full overflow-auto">
              <CfTable<CfD1Database>
                bem="comp-cloudflare-storage__d1"
                rpType="cloudflare.d1-database"
                resourceId={resourceId}
                rows={databases}
                rowId={(d) => d.uuid}
                rowLabel={(d) => d.name}
                onRowClick={(d) => setD1Db(d)}
                emptyText="No D1 databases."
                columns={[
                  { key: "name", label: "Database", render: (d) => <span className="font-medium">{d.name}</span> },
                  { key: "tables", label: "Tables", render: (d) => d.num_tables ?? "" },
                  { key: "size", label: "Size", render: (d) => (d.file_size ? `${Math.round(d.file_size / 1024)} KB` : "") },
                ]}
                actions={(d) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => askDelete(`D1 database ${d.name}`, async () => { await call(`${ST}.deleteD1Database`, { databaseId: d.uuid }); })}
                  >
                    Delete
                  </Button>
                )}
              />
            </div>
          )}

          {section === "d1" && d1Db && d1Adapter && (
            <div className="comp-cloudflare-storage__d1-editor flex h-full flex-col">
              <div className="flex items-center gap-2 border-b px-3 py-1.5">
                <Button variant="ghost" size="sm" onClick={() => setD1Db(null)}>
                  <ArrowLeft className="mr-1 h-3.5 w-3.5" /> Databases
                </Button>
                <span className="font-medium">{d1Db.name}</span>
              </div>
              <div className="min-h-0 flex-1">
                <DbTable adapter={d1Adapter} />
              </div>
            </div>
          )}

          {section === "kv" && !kvNs && (
            <div className="h-full overflow-auto">
              <CfTable<CfKvNamespace>
                bem="comp-cloudflare-storage__kv"
                rpType="cloudflare.kv-namespace"
                resourceId={resourceId}
                rows={namespaces}
                rowId={(n) => n.id}
                rowLabel={(n) => n.title}
                onRowClick={(n) => void loadKvKeys(n)}
                emptyText="No KV namespaces."
                columns={[{ key: "title", label: "Namespace", render: (n) => <span className="font-medium">{n.title}</span> }]}
                actions={(n) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => askDelete(`KV namespace ${n.title}`, async () => { await call(`${ST}.deleteKvNamespace`, { namespaceId: n.id }); })}
                  >
                    Delete
                  </Button>
                )}
              />
            </div>
          )}

          {section === "kv" && kvNs && (
            <div className="comp-cloudflare-storage__kv-browser flex h-full min-h-0">
              <div className="flex w-1/2 flex-col overflow-hidden border-r">
                <div className="flex items-center gap-2 border-b px-2 py-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setKvNs(null)}>
                    <ArrowLeft className="mr-1 h-3.5 w-3.5" /> Namespaces
                  </Button>
                  <span className="font-medium">{kvNs.title}</span>
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                  <CfTable<CfKvKey>
                    bem="comp-cloudflare-storage__kv-keys"
                    rpType="cloudflare.kv-key"
                    resourceId={resourceId}
                    rows={kvKeys}
                    rowId={(k) => k.name}
                    rowLabel={(k) => k.name}
                    onRowClick={(k) => void openKvKey(k.name)}
                    emptyText="No keys."
                    columns={[{ key: "name", label: "Key", render: (k) => k.name }]}
                    actions={(k) => (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          askDelete(`key ${k.name}`, async () => {
                            await call(`${ST}.deleteKvKey`, { namespaceId: kvNs.id, key: k.name });
                            await loadKvKeys(kvNs);
                          })
                        }
                      >
                        Delete
                      </Button>
                    )}
                  />
                </div>
              </div>
              <div className="flex w-1/2 flex-col gap-2 p-3">
                {kvSelected ? (
                  <>
                    <span className="font-medium">{kvSelected}</span>
                    <textarea
                      className="comp-cloudflare-storage__kv-value min-h-0 flex-1 resize-none rounded-md border bg-transparent p-2 outline-none"
                      value={kvValue}
                      onChange={(e) => setKvValue(e.target.value)}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                    />
                    <div>
                      <Button
                        size="sm"
                        disabled={busy || !kvLoaded}
                        onClick={() =>
                          void runAction(async () => {
                            await call(`${ST}.putKvValue`, { namespaceId: kvNs.id, key: kvSelected, value: kvValue });
                          })
                        }
                      >
                        Save value
                      </Button>
                    </div>
                  </>
                ) : (
                  <span className="opacity-70">Select a key to view its value.</span>
                )}
              </div>
            </div>
          )}

          {section === "hyperdrive" && (
            <div className="h-full overflow-auto">
              <CfTable<CfHyperdriveConfig>
                bem="comp-cloudflare-storage__hyperdrive"
                rpType="cloudflare.hyperdrive-config"
                resourceId={resourceId}
                rows={configs}
                rowId={(c) => c.id}
                rowLabel={(c) => c.name}
                emptyText="No Hyperdrive configs. Create/update via the agent tools or apiRequest (origin carries DB credentials — the v1 UI is read + delete)."
                columns={[
                  { key: "name", label: "Config", render: (c) => <span className="font-medium">{c.name}</span> },
                  { key: "origin", label: "Origin", render: (c) => String((c.origin as { host?: string })?.host ?? "") },
                ]}
                actions={(c) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => askDelete(`Hyperdrive config ${c.name}`, async () => { await call(`${ST}.deleteHyperdriveConfig`, { configId: c.id }); })}
                  >
                    Delete
                  </Button>
                )}
              />
            </div>
          )}
        </CapabilityGate>
      </div>

      {createModal && (
        <NamePromptModal
          title={section === "r2" ? "New R2 bucket" : section === "d1" ? "New D1 database" : "New KV namespace"}
          label={section === "kv" ? "Title" : "Name"}
          placeholder={section === "r2" ? "my-bucket" : section === "d1" ? "my-database" : "my-namespace"}
          busy={busy}
          onClose={() => setCreateModal(false)}
          onSubmit={(name) => void handleCreate(name)}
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
  );
}
