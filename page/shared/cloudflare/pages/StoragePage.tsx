// Four lists: R2, D1, KV and Hyperdrive. The left sidebar chooses the list, or one item of it.
// D1 opens the full db-table editor (table browser + SQL console) via the
// shared SQLite-over-runSql adapter; KV opens a namespace's keys.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Textarea } from "@rightplace/ui";
import { DbTable, createSqliteRunnerAdapter } from "@rightplace/db-table";
import type { DbAdapter } from "@rightplace/db-table";
import { Archive, Database, Key, ListTree, Table2, Zap } from "lucide-react";
import { CfLinesSkeleton } from "../../cloudflare/components/CfSkeleton.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfChangedElsewhere, CfDetails, CfFacts, CfNameForm, CfSection, DeleteButton } from "../../cloudflare/components/CfDrawer.js";
import { CfCrumb, CfPageBar } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { DASH, dateColumn, formatDate, numberColumn, laterColumn, pickColumn, readFact, textColumn } from "../../cloudflare/components/columns.js";
import { useCfDetail, useCfList, type CfList } from "../../cloudflare/components/useCfData.js";
import { useAsyncAction, useCfMethods, type CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraft, useDraftGuard, type DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import { R2Files } from "./R2Files.js";
import { useCfFacts } from "../../cloudflare/components/useCfFacts.js";
import { useStorageNav } from "../../cloudflare/components/useStorageMenu.js";
import { STORAGE_SECTIONS, type StorageSection } from "../../cloudflare/lib/cloudflare-host-sidebar.js";
import { cfErrorMessage } from "../../cloudflare/lib/formatError.js";
import { sizeOf } from "../../cloudflare/lib/r2Files.js";
import type {
  CfBucketFacts,
  CfCapabilityArea,
  CfD1Database,
  CfHyperdriveConfig,
  CfKvKey,
  CfKvNamespace,
  CfR2Bucket,
} from "../../cloudflare/lib/types.js";

const ST = "@rightplace/cloudflare-storage";
const BEM = "comp-cloudflare-storage";

/** The heading of each list, and its name where the token has no access. */
const SECTIONS: Record<StorageSection, { title: string; label: string; area: CfCapabilityArea }> = {
  r2: { title: "R2 buckets", label: "R2", area: "r2" },
  d1: { title: "D1 databases", label: "D1", area: "d1" },
  kv: { title: "KV namespaces", label: "KV", area: "kv" },
  hyperdrive: { title: "Hyperdrive configs", label: "Hyperdrive", area: "hyperdrive" },
};

const sizeLabel = (bytes?: number) => (bytes ? `${Math.round(bytes / 1024)} KB` : "");
const bucketOf = (fact: CfBucketFacts) => fact.bucket;
const hostOf = (url: string) => url.replace(/^https:\/\//, "");
/** "tmp/ after 30 days", one for each rule. */
const deletesText = (deletes: CfBucketFacts["deletes"]) =>
  deletes.map((rule) => `${rule.prefix || "All files"} ${rule.days !== undefined ? `after ${rule.days} ${rule.days === 1 ? "day" : "days"}` : `on ${rule.date?.slice(0, 10) ?? "a date"}`}`).join(", ");
const originHost = (c: CfHyperdriveConfig) => String((c.origin as { host?: string } | undefined)?.host ?? "");

const NAMESPACE_COLUMNS = [
  textColumn<CfKvNamespace>("title", "Namespace", (n) => n.title, { width: 320, minWidth: 160 }),
];
const KEY_COLUMNS = [
  textColumn<CfKvKey>("name", "Key", (k) => k.name, { width: 420, minWidth: 160 }),
  dateColumn<CfKvKey>("expires", "Expires", (k) => expiry(k)),
];
const D1_COLUMNS = [
  textColumn<CfD1Database>("name", "Database", (d) => d.name, { width: 280, minWidth: 160 }),
  numberColumn<CfD1Database>("size", "Size", (d) => (d.file_size ? Math.round(d.file_size / 1024) : null), { cell: ({ value }) => (value == null ? DASH : `${value} KB`) }),
];
const HYPERDRIVE_COLUMNS = [
  textColumn<CfHyperdriveConfig>("name", "Config", (c) => c.name, { width: 280, minWidth: 160 }),
  textColumn<CfHyperdriveConfig>("origin", "Origin", originHost, { width: 320 }),
];

/** Cloudflare gives a key's expiry in seconds. */
function expiry(key: CfKvKey): string {
  return key.expiration ? new Date(key.expiration * 1000).toISOString() : "";
}

interface KeyPage { keys: CfKvKey[]; cursor?: string }

/** Keys come 1000 at a time. A namespace can hold millions, so the page stops at this many and says so. */
const MOST_KEYS = 10_000;

async function allKeys(read: (cursor?: string) => Promise<KeyPage>): Promise<CfKvKey[]> {
  const all: CfKvKey[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    all.push(...page.keys);
    cursor = page.cursor;
  } while (cursor && all.length < MOST_KEYS);
  return all;
}

export default function StoragePage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const { draft, discardModal } = useDraftGuard();
  const { place, asked, go: goTo, follow, publish, setGuard } = useStorageNav();
  const { section, item, label: itemLabel = item ?? "" } = place;
  // A bucket, a database and a namespace open as pages of their own; a config in the drawer.
  const bucket = section === "r2" ? item : undefined;
  const d1Db = useMemo(() => (section === "d1" && item !== undefined ? { uuid: item, name: itemLabel } : null), [section, item, itemLabel]);
  const kvNs = useMemo(() => (section === "kv" && item !== undefined ? { id: item, title: itemLabel } : null), [section, item, itemLabel]);
  // What was asked for, not what the drawer shows since.
  const wanted = useRef({ id: null as string | null, asked: 0 });
  if (wanted.current.asked !== asked) wanted.current = { id: item ?? null, asked };
  const request = wanted.current;

  const load = useMemo(
    () => ({
      r2: section === "r2" ? () => call<CfR2Bucket[]>(`${ST}.listBuckets`) : null,
      d1: section === "d1" ? () => call<CfD1Database[]>(`${ST}.listD1Databases`) : null,
      kv: section === "kv" ? () => call<CfKvNamespace[]>(`${ST}.listKvNamespaces`) : null,
      hyperdrive: section === "hyperdrive" ? () => call<CfHyperdriveConfig[]>(`${ST}.listHyperdriveConfigs`) : null,
    }),
    [call, section],
  );
  const namespaceId = kvNs?.id;
  const loadKeys = useMemo(
    () => (namespaceId ? () => allKeys((cursor) => call<KeyPage>(`${ST}.listKvKeys`, { namespaceId, ...(cursor && { cursor }) })) : null),
    [call, namespaceId],
  );
  const buckets = useCfList(ctx, load.r2);
  const databases = useCfList(ctx, load.d1, !d1Db);
  const namespaces = useCfList(ctx, load.kv, !kvNs);
  const configs = useCfList(ctx, load.hyperdrive);
  const keys = useCfList(ctx, loadKeys);

  const source = { r2: buckets, d1: databases, kv: namespaces, hyperdrive: configs }[section] as CfList<unknown>;
  useEffect(() => {
    const read = STORAGE_SECTIONS.find((s) => s.id === section)?.children?.read;
    if (read && source.ready && !source.loading && !source.error) publish(section, source.rows.map((row) => read(row as Record<string, unknown>)));
  }, [section, source.ready, source.loading, source.error, source.rows, publish]);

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

  const readBuckets = useCallback((names: string[]) => call<CfBucketFacts[]>(`${ST}.listBucketFacts`, { buckets: names }), [call]);
  const bucketFacts = useCfFacts(buckets.rows.map((b) => b.name), readBuckets, bucketOf);
  const bucketColumns = useMemo(
    () => {
      const rawFactOf = (b: CfR2Bucket) => bucketFacts.of(b.name);
      const factOf = (b: CfR2Bucket) => readFact(rawFactOf(b));
      return [
      textColumn<CfR2Bucket>("name", "Bucket", (b) => b.name, { width: 280, minWidth: 160 }),
      laterColumn(numberColumn<CfR2Bucket>("size", "Size", (b) => factOf(b)?.bytes, { cell: ({ value }) => (value == null ? DASH : sizeOf(value as number)) }), rawFactOf),
      laterColumn(numberColumn<CfR2Bucket>("files", "Files", (b) => factOf(b)?.files, { cell: ({ value }) => (value == null ? DASH : (value as number).toLocaleString()) }), rawFactOf),
      laterColumn(textColumn<CfR2Bucket>("address", "Public address", (b) => factOf(b)?.addresses.map((one) => hostOf(one.url)).join(", "), { width: 260 }), rawFactOf),
      laterColumn(textColumn<CfR2Bucket>("deletes", "Deletes by itself", (b) => deletesText(factOf(b)?.deletes ?? []), { width: 190 }), rawFactOf),
      dateColumn<CfR2Bucket>("created", "Created", (b) => b.creation_date),
      pickColumn("location", "Location", buckets.rows, (b) => b.location ?? "auto"),
      ];
    },
    [buckets.rows, bucketFacts],
  );

  const removal = (label: string, method: string, params: Record<string, unknown>, reload: () => Promise<void>) => ({
    title: `Delete ${label}`,
    message: `Delete ${label}? This cannot be undone.`,
    run: async () => {
      await call(`${ST}.${method}`, params);
      await reload();
    },
  });
  /** A whole bucket or database: the name is typed first, and Cloudflare's copy has to have it too. */
  const wholeRemoval = (label: string, name: string, method: string, params: Record<string, unknown>, reload: () => Promise<void>) => ({
    ...removal(`${label} ${name}`, method, { ...params, name }, reload),
    typed: { name, allowed: async () => (await call<{ allowed: boolean }>("@rightplace/cloudflare-core.getDeletionSetting")).allowed },
  });
  const creation = (label: string, title: string, field: string, placeholder: string, method: string, param: string, reload: () => Promise<void>) => ({
    label,
    title,
    render: (done: () => void) => (
      <CfNameForm
        label={field}
        placeholder={placeholder}
        draft={draft}
        onDone={done}
        onSubmit={async (name) => {
          await call(`${ST}.${method}`, { [param]: name });
          await reload();
        }}
      />
    ),
  });

  const { area, label: areaLabel, title } = SECTIONS[section];
  const listed = kvNs ? keys : { r2: buckets, d1: databases, kv: namespaces, hyperdrive: configs }[section];
  const clearError = () => setError(null);
  const shared = { ctx, resourceId, busy, runAction, draft, clearError };
  // The sidebar leaves a place the same way: unsaved changes are asked about first.
  useEffect(() => setGuard((next) => draft.guard(() => { setError(null); next(); })), [setGuard, draft, setError]);

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
      <CfPageBar bem={BEM}>
        {d1Db ? (
          <CfCrumb bem={BEM} back="Databases" title={d1Db.name} onBack={() => goTo({ section: "d1" })} />
        ) : bucket !== undefined ? (
          <CfCrumb bem={BEM} back="Buckets" title={bucket} onBack={() => goTo({ section: "r2" })} />
        ) : kvNs ? (
          <CfCrumb bem={BEM} back="Namespaces" title={kvNs.title} onBack={() => goTo({ section: "kv" })} />
        ) : (
          <span className="font-medium">{title}</span>
        )}
      </CfPageBar>

      <div className={`${BEM}__content min-h-0 flex-1 overflow-hidden`}>
        <CapabilityGate ctx={ctx} area={area} label={areaLabel} error={error ?? (d1Db || bucket !== undefined ? null : listed.error)}>
          {bucket !== undefined && (
            <R2Files key={bucket} ctx={ctx} resourceId={resourceId} call={call} bucket={bucket} folder={place.folder ?? ""} busy={busy} runAction={runAction}
              onFolder={(folder) => goTo({ section: "r2", item: bucket, label: bucket, ...(folder && { folder }) })} />
          )}
          {section === "r2" && bucket === undefined && (
            <CfRecordsView<CfR2Bucket>
              {...shared}
              bem={`${BEM}__buckets`}
              rpType="cloudflare.bucket"
              storageKey="table:buckets"
              child={{ label: "Files", open: (b) => goTo({ section: "r2", item: b.name, label: b.name }) }}
              viewLabel="All buckets"
              icon={Archive}
              list={buckets}
              rowKey="name"
              rowLabel={(b) => b.name}
              columns={bucketColumns}
              emptyText="No R2 buckets."
              onRefresh={() => { bucketFacts.again(); void buckets.reload(); }}
              add={creation("New bucket", "New R2 bucket", "Name", "my-bucket", "createBucket", "name", buckets.reload)}
              remove={(b) => wholeRemoval("bucket", b.name, "deleteBucket", {}, buckets.reload)}
              renderDetail={(b, { askRemove }) => (
                <CfDetails>
                  <CfSection>
                    <Button size="sm" className={`${BEM}__open-files gap-1.5`} onClick={() => goTo({ section: "r2", item: b.name, label: b.name })}>
                      <ListTree size={14} /> Files
                    </Button>
                  </CfSection>
                  <CfSection title="Bucket" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                    <CfFacts facts={[["Created", formatDate(b.creation_date)], ["Location", b.location ?? "auto"], ["Storage class", b.storage_class]]} />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "d1" && !d1Db && (
            <CfRecordsView<CfD1Database>
              {...shared}
              bem={`${BEM}__d1`}
              rpType="cloudflare.d1-database"
              storageKey="table:d1"
              viewLabel="All databases"
              icon={Database}
              list={databases}
              rowKey="uuid"
              rowLabel={(d) => d.name}
              columns={D1_COLUMNS}
              emptyText="No D1 databases."
              onRefresh={() => void databases.reload()}
              child={{ label: "Tables", open: (d) => goTo({ section: "d1", item: d.uuid, label: d.name }) }}
              add={creation("New database", "New D1 database", "Name", "my-database", "createD1Database", "name", databases.reload)}
              remove={(d) => wholeRemoval("D1 database", d.name, "deleteD1Database", { databaseId: d.uuid }, databases.reload)}
              renderDetail={(d, { askRemove }) => (
                <CfDetails>
                  <CfSection>
                    <Button size="sm" className={`${BEM}__open-tables gap-1.5`} onClick={() => goTo({ section: "d1", item: d.uuid, label: d.name })}>
                      <Table2 size={14} /> Tables and SQL
                    </Button>
                  </CfSection>
                  <CfSection title="Database" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                    <CfFacts
                      facts={[
                        ["Size", sizeLabel(d.file_size)],
                        ["Version", d.version],
                        ["Created", formatDate(d.created_at)],
                        ["Database ID", d.uuid],
                      ]}
                    />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "d1" && d1Db && d1Adapter && (
            <div className={`${BEM}__d1-editor h-full min-h-0`}>
              <DbTable adapter={d1Adapter} />
            </div>
          )}

          {section === "kv" && !kvNs && (
            <CfRecordsView<CfKvNamespace>
              {...shared}
              bem={`${BEM}__kv`}
              rpType="cloudflare.kv-namespace"
              storageKey="table:kv"
              viewLabel="All namespaces"
              icon={Key}
              list={namespaces}
              rowKey="id"
              rowLabel={(n) => n.title}
              columns={NAMESPACE_COLUMNS}
              emptyText="No KV namespaces."
              onRefresh={() => void namespaces.reload()}
              child={{ label: "Keys", open: (n) => goTo({ section: "kv", item: n.id, label: n.title }) }}
              add={creation("New namespace", "New KV namespace", "Title", "my-namespace", "createKvNamespace", "title", namespaces.reload)}
              remove={(n) => wholeRemoval("KV namespace", n.title, "deleteKvNamespace", { namespaceId: n.id }, namespaces.reload)}
              renderDetail={(n, { askRemove }) => (
                <CfDetails>
                  <CfSection>
                    <Button size="sm" className={`${BEM}__open-keys gap-1.5`} onClick={() => goTo({ section: "kv", item: n.id, label: n.title })}>
                      <ListTree size={14} /> Keys
                    </Button>
                  </CfSection>
                  <CfSection title="Namespace" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                    <CfFacts facts={[["Title", n.title], ["Namespace ID", n.id]]} />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "kv" && kvNs && (
            <CfRecordsView<CfKvKey>
              {...shared}
              bem={`${BEM}__kv-keys`}
              rpType="cloudflare.kv-key"
              storageKey={`table:kv-keys:${kvNs.id}`}
              viewLabel={keys.rows.length >= MOST_KEYS ? `First ${keys.rows.length} keys` : "All keys"}
              icon={Key}
              list={keys}
              rowKey="name"
              rowLabel={(k) => k.name}
              columns={KEY_COLUMNS}
              emptyText="No keys."
              onRefresh={() => void keys.reload()}
              remove={(k) => removal(`key ${k.name}`, "deleteKvKey", { namespaceId: kvNs.id, key: k.name }, keys.reload)}
              renderDetail={(k, { askRemove }) => (
                <KvKeyDetail ctx={ctx} call={call} namespaceId={kvNs.id} kvKey={k} busy={busy} draft={draft} onRemove={askRemove} />
              )}
            />
          )}

          {section === "hyperdrive" && (
            <CfRecordsView<CfHyperdriveConfig>
              {...shared}
              bem={`${BEM}__hyperdrive`}
              rpType="cloudflare.hyperdrive-config"
              storageKey="table:hyperdrive"
              request={request}
              onShown={follow}
              viewLabel="All configs"
              icon={Zap}
              list={configs}
              rowKey="id"
              rowLabel={(c) => c.name}
              columns={HYPERDRIVE_COLUMNS}
              emptyText="No Hyperdrive configs. Create/update via the agent tools or apiRequest (origin carries DB credentials — the v1 UI is read + delete)."
              onRefresh={() => void configs.reload()}
              remove={(c) => wholeRemoval("Hyperdrive config", c.name, "deleteHyperdriveConfig", { configId: c.id }, configs.reload)}
              renderDetail={(c, { askRemove }) => {
                // Named one by one: an origin may carry database credentials.
                const origin = (c.origin ?? {}) as { scheme?: string; host?: string; port?: number; database?: string; user?: string };
                return (
                  <CfDetails>
                    <CfSection title="Config" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                      <CfFacts
                        facts={[
                          ["Host", origin.host],
                          ["Port", origin.port],
                          ["Scheme", origin.scheme],
                          ["Database", origin.database],
                          ["User", origin.user],
                          ["Config ID", c.id],
                        ]}
                      />
                    </CfSection>
                  </CfDetails>
                );
              }}
            />
          )}
        </CapabilityGate>
      </div>
      {discardModal}
    </div>
  );
}

function KvKeyDetail({ ctx, call, namespaceId, kvKey, busy, draft, onRemove }: {
  ctx: AppletCtx;
  call: CfMethods["call"];
  namespaceId: string;
  kvKey: CfKvKey;
  busy: boolean;
  draft: DraftGuard;
  onRemove: () => void;
}) {
  const key = kvKey.name;
  // Null until the key's own value was read. Only then may it be saved.
  const [saved, setSaved] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = saved !== null && value !== saved;
  useDraft(draft, dirty, saving);
  const read = useCfDetail(ctx, () => call<{ value: string }>(`${ST}.getKvValue`, { namespaceId, key }), dirty || saving);

  useEffect(() => {
    if (!read.ready || !read.data) return;
    setSaved(read.data.value);
    setValue(read.data.value);
  }, [read.ready, read.data]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await call(`${ST}.putKvValue`, { namespaceId, key, value });
      setSaved(value);
      read.replace({ value });
    } catch (e) {
      setError(cfErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`${BEM}__kv-detail flex min-h-0 flex-1 flex-col`}>
      <CfSection title="Key" actions={<DeleteButton disabled={busy || saving} onClick={onRemove} />}>
        <CfFacts facts={[["Name", key], ["Expires", formatDate(expiry(kvKey))]]} />
      </CfSection>
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 py-3">
        <h3 className="font-medium">Value</h3>
        {saved === null && !read.error && <CfLinesSkeleton label="Loading the value" lines={5} />}
        {(error ?? read.error) && <p role="alert" className="break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error ?? read.error}</p>}
        {saved !== null && (
          <>
            <Textarea
              aria-label="Value"
              className={`${BEM}__kv-value min-h-0 flex-1 resize-none`}
              value={value}
              disabled={saving}
              onChange={(e) => setValue(e.target.value)}
            />
            {read.changedElsewhere && !saving && <CfChangedElsewhere what="value" />}
            <div className="flex gap-2">
              {dirty && (
                <Button variant="outline" size="lg" className="flex-1" onClick={() => { setError(null); setValue(saved); }} disabled={saving}>Cancel</Button>
              )}
              <Button size="lg" className={`${BEM}__save-value flex-1`} onClick={() => void save()} disabled={busy || saving}>
                {saving ? "Saving..." : "Save value"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
