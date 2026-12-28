// Two menus of the sidebar: Workers (with Queues behind a tab), and Pages with the deployments of one project.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal } from "@rightplace/ui";
import { FileCode, Layers, ListTree, Plus, Rocket, Trash2, Zap } from "lucide-react";
import { CfLinesSkeleton } from "../../cloudflare/components/CfSkeleton.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfDetails, CfFacts, CfMiniList, CfNameForm, CfSection, DeleteButton } from "../../cloudflare/components/CfDrawer.js";
import { CfCrumb, CfPageBar, CfTabs } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { DASH, dateColumn, formatDate, laterColumn, numberColumn, pickColumn, readFact, statusTone, textColumn } from "../../cloudflare/components/columns.js";
import { useCfDetail, useCfList } from "../../cloudflare/components/useCfData.js";
import { useCfFacts, type CfFact } from "../../cloudflare/components/useCfFacts.js";
import { useAsyncAction, useCfMethods, type CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import { usePagesNav } from "../../cloudflare/components/useStorageMenu.js";
import type { CfCapabilityArea, CfPagesDeployment, CfPagesProject, CfQueue, CfWorkerAddress, CfWorkerFacts, CfWorkerScript } from "../../cloudflare/lib/types.js";

const W = "@rightplace/cloudflare-workers";
const BEM = "comp-cloudflare-workers";

type Section = "workers" | "pages" | "queues";
const SECTIONS: Array<{ id: Section; label: string; area: CfCapabilityArea }> = [
  { id: "workers", label: "Workers", area: "workers" },
  { id: "pages", label: "Pages", area: "pages" },
  { id: "queues", label: "Queues", area: "queues" },
];
const TABS = [{ id: "workers", label: "Workers" }, { id: "queues", label: "Queues" }] as const;

interface WorkerSecret {
  name: string;
}

const scriptOf = (fact: CfWorkerFacts) => fact.script;

/** What a Worker is connected to, by the name its code uses; variables and secrets are no connection. */
const KINDS: Record<string, string> = { d1: "D1", r2_bucket: "R2", kv_namespace: "KV", queue: "Queue", service: "Worker", durable_object_namespace: "Durable Object", hyperdrive: "Hyperdrive", ai: "AI", vectorize: "Vectorize", analytics_engine: "Analytics", browser: "Browser", send_email: "Email", workflow: "Workflow" };
const connections = (facts?: CfWorkerFacts) =>
  facts?.bindings.filter((b) => KINDS[b.type]).map((b) => `${KINDS[b.type]} ${b.type === "r2_bucket" || b.type === "service" || b.type === "queue" ? b.target ?? b.name : b.name}`).join(", ");

const RESULTS: Record<string, string> = { success: "Done", failure: "Failed", active: "Running", canceled: "Stopped", idle: "Waiting", skipped: "Skipped" };
const resultOf = (d?: CfPagesDeployment | null) => (d?.latest_stage?.status ? RESULTS[d.latest_stage.status] ?? d.latest_stage.status : undefined);
const resultCell = ({ value }: { value: unknown }) =>
  value ? <span className={value === "Failed" ? "text-destructive" : statusTone(value === "Done" ? "active" : undefined)}>{String(value)}</span> : <span className="opacity-70">{DASH}</span>;
const commitOf = (d?: CfPagesDeployment | null) => d?.deployment_trigger?.metadata?.commit_message?.split("\n")[0];
const branchOf = (d?: CfPagesDeployment | null) => d?.deployment_trigger?.metadata?.branch;
/** Its own domains; the pages.dev one stands in the next column. */
const ownDomains = (p: CfPagesProject) => p.domains?.filter((domain) => domain !== p.subdomain).join(", ");
const QUEUE_COLUMNS = [
  textColumn<CfQueue>("name", "Queue", (q) => q.queue_name, { width: 280, minWidth: 160 }),
  numberColumn<CfQueue>("producers", "Producers", (q) => q.producers_total_count ?? 0),
  numberColumn<CfQueue>("consumers", "Consumers", (q) => q.consumers_total_count ?? 0),
];

export default function WorkersPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const { draft, discardModal } = useDraftGuard();
  const [tab, setSection] = useState<"workers" | "queues">("workers");
  const { pages, asked, setGuard } = usePagesNav();
  const section: Section = pages ? "pages" : tab;
  const [project, setProject] = useState<CfPagesProject | null>(null);

  const load = useMemo(
    () => ({
      workers: section === "workers" ? () => call<CfWorkerScript[]>(`${W}.listWorkers`) : null,
      pages: section === "pages" ? () => call<CfPagesProject[]>(`${W}.listPagesProjects`) : null,
      queues: section === "queues" ? () => call<CfQueue[]>(`${W}.listQueues`) : null,
    }),
    [call, section],
  );
  const projectName = project?.name;
  const loadDeployments = useMemo(
    () =>
      projectName
        ? async () => {
            const res = await call<{ result?: CfPagesDeployment[] } | CfPagesDeployment[]>(`${W}.listPagesDeployments`, { projectName });
            return Array.isArray(res) ? res : res?.result;
          }
        : null,
    [call, projectName],
  );
  const workers = useCfList(ctx, load.workers);
  const projects = useCfList(ctx, load.pages, !project);
  const queues = useCfList(ctx, load.queues);
  const deployments = useCfList(ctx, loadDeployments);

  const readFacts = useCallback((scriptNames: string[]) => call<CfWorkerFacts[]>(`${W}.listWorkerFacts`, { scriptNames }), [call]);
  const facts = useCfFacts(workers.rows.map((w) => w.id), readFacts, scriptOf);
  const hasWorkers = workers.rows.length > 0;
  const loadAddresses = useMemo(() => (hasWorkers ? () => call<CfWorkerAddress[]>(`${W}.listWorkerAddresses`) : null), [call, hasWorkers]);
  const { rows: addressRows, ready: addressesReady, error: addressError, reload: reloadAddresses } = useCfList(ctx, loadAddresses, false);
  const workerColumns = useMemo(() => {
    const rawFactOf = (w: CfWorkerScript) => facts.of(w.id);
    const factOf = (w: CfWorkerScript) => readFact(rawFactOf(w));
    // Both the domains and the script's own answer say where it is reached.
    const addressFactOf = (w: CfWorkerScript): CfFact<object> => (!addressesReady ? undefined : addressError ? { error: addressError } : rawFactOf(w));
    const reached = (w: CfWorkerScript) =>
      [...new Set([...addressRows.filter((one) => one.script === w.id).map((one) => one.address), factOf(w)?.address])].filter(Boolean).join(", ");
    return [
      textColumn<CfWorkerScript>("name", "Script", (w) => w.id, { width: 280, minWidth: 160 }),
      laterColumn(textColumn<CfWorkerScript>("address", "Address", reached, { width: 280 }), addressFactOf),
      laterColumn(textColumn<CfWorkerScript>("connected", "Connected to", (w) => connections(factOf(w)), { width: 240 }), rawFactOf),
      laterColumn(textColumn<CfWorkerScript>("schedule", "Schedule", (w) => factOf(w)?.schedules.join(", "), { width: 140 }), rawFactOf),
      pickColumn("logs", "Logs", workers.rows, (w) => (w.observability?.enabled || w.observability?.logs?.enabled ? "On" : "Off"), { width: 90 }),
      dateColumn<CfWorkerScript>("modified", "Modified", (w) => w.modified_on),
      dateColumn<CfWorkerScript>("created", "Created", (w) => w.created_on),
      pickColumn("usage", "Usage model", workers.rows, (w) => w.usage_model),
    ];
  }, [workers.rows, facts, addressRows, addressesReady, addressError]);
  const projectColumns = useMemo(
    () => [
      textColumn<CfPagesProject>("name", "Project", (p) => p.name, { width: 220, minWidth: 140 }),
      textColumn<CfPagesProject>("domains", "Domains", ownDomains, { width: 260 }),
      textColumn<CfPagesProject>("subdomain", "Subdomain", (p) => p.subdomain, { width: 230 }),
      pickColumn("result", "Last deploy", projects.rows, (p) => resultOf(p.latest_deployment), { cell: resultCell }),
      dateColumn<CfPagesProject>("latest", "Deployed", (p) => p.latest_deployment?.created_on),
      pickColumn("branch", "Branch", projects.rows, (p) => p.production_branch),
      textColumn<CfPagesProject>("commit", "Last change", (p) => commitOf(p.latest_deployment), { width: 320 }),
      pickColumn("framework", "Framework", projects.rows, (p) => p.framework),
      dateColumn<CfPagesProject>("created", "Created", (p) => p.created_on),
    ],
    [projects.rows],
  );
  const deploymentColumns = useMemo(
    () => [
      textColumn<CfPagesDeployment>("id", "Deployment", (d) => d.id, { width: 130, cell: ({ value }) => String(value).slice(0, 8) }),
      pickColumn("result", "Result", deployments.rows, resultOf, { cell: resultCell }),
      dateColumn<CfPagesDeployment>("created", "Created", (d) => d.created_on),
      pickColumn("environment", "For", deployments.rows, (d) => d.environment),
      pickColumn("branch", "Branch", deployments.rows, branchOf),
      textColumn<CfPagesDeployment>("commit", "Change", commitOf, { width: 320 }),
      textColumn<CfPagesDeployment>("url", "URL", (d) => d.url, { width: 320 }),
    ],
    [deployments.rows],
  );

  const { area, label: areaLabel } = SECTIONS.find((s) => s.id === section)!;
  const listed = project ? deployments : { workers, pages: projects, queues }[section];
  const clearError = () => setError(null);
  const shared = { ctx, resourceId, busy, runAction, draft, clearError };
  const go = (move: () => void) => draft.guard(() => { clearError(); move(); });
  // The sidebar leads here too: it asks about unsaved text first, and starts at the list.
  useEffect(() => setGuard((next) => draft.guard(() => { setError(null); next(); })), [setGuard, draft, setError]);
  useEffect(() => setProject(null), [asked]);

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
      <CfPageBar bem={BEM}>
        {project ? (
          <CfCrumb bem={BEM} back="Pages" title={project.name} onBack={() => go(() => setProject(null))} />
        ) : section === "pages" ? (
          <span className="font-medium">Pages</span>
        ) : (
          <CfTabs bem={BEM} tabs={TABS} value={section} onChange={(next) => go(() => setSection(next))} />
        )}
      </CfPageBar>

      <div className={`${BEM}__content min-h-0 flex-1`}>
        <CapabilityGate ctx={ctx} area={area} label={areaLabel} error={error ?? listed.error}>
          {section === "workers" && (
            <CfRecordsView<CfWorkerScript>
              {...shared}
              bem={`${BEM}__scripts`}
              rpType="cloudflare.worker"
              storageKey="table:workers"
              viewLabel="All Workers"
              icon={FileCode}
              list={workers}
              rowKey="id"
              rowLabel={(w) => w.id}
              columns={workerColumns}
              emptyText="No Workers. Deploy with wrangler; this view inspects scripts + manages secrets."
              onRefresh={() => { facts.again(); void reloadAddresses(); void workers.reload(); }}
              renderDetail={(w) => (
                <WorkerDetail ctx={ctx} call={call} resourceId={resourceId} worker={w} busy={busy} error={error} clearError={clearError} runAction={runAction} />
              )}
            />
          )}

          {section === "pages" && !project && (
            <CfRecordsView<CfPagesProject>
              {...shared}
              bem={`${BEM}__pages`}
              rpType="cloudflare.pages-project"
              storageKey="table:pages"
              viewLabel="All projects"
              icon={Layers}
              list={projects}
              rowKey="id"
              rowLabel={(p) => p.name}
              columns={projectColumns}
              emptyText="No Pages projects."
              onRefresh={() => void projects.reload()}
              child={{ label: "Deployments", open: (p) => go(() => setProject(p)) }}
              renderDetail={(p) => (
                <CfDetails>
                  <CfSection>
                    <Button size="sm" className={`${BEM}__open-deployments gap-1.5`} onClick={() => go(() => setProject(p))}>
                      <ListTree size={14} /> Deployments
                    </Button>
                  </CfSection>
                  <CfSection title="Project">
                    <CfFacts
                      facts={[
                        ["Subdomain", p.subdomain],
                        ["Domains", p.domains?.join("\n")],
                        ["Branch", p.production_branch],
                        ["Latest deploy", formatDate(p.latest_deployment?.created_on)],
                        ["Latest URL", p.latest_deployment?.url],
                        ["Created", formatDate(p.created_on)],
                        ["Project ID", p.id],
                      ]}
                    />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "pages" && project && (
            <CfRecordsView<CfPagesDeployment>
              {...shared}
              bem={`${BEM}__deployments`}
              rpType="cloudflare.pages-deployment"
              storageKey={`table:deployments:${project.name}`}
              viewLabel="Latest 25 deployments"
              icon={Rocket}
              list={deployments}
              rowKey="id"
              rowLabel={(d) => d.id}
              columns={deploymentColumns}
              emptyText="No deployments."
              onRefresh={() => void deployments.reload()}
              renderDetail={(d) => (
                <CfDetails>
                  <CfSection title="Deployment">
                    <CfFacts facts={[["Created", formatDate(d.created_on)], ["URL", d.url], ["Environment", d.environment], ["Result", resultOf(d)], ["Branch", branchOf(d)], ["Change", d.deployment_trigger?.metadata?.commit_message], ["Commit", d.deployment_trigger?.metadata?.commit_hash], ["Deployment ID", d.id]]} />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "queues" && (
            <CfRecordsView<CfQueue>
              {...shared}
              bem={`${BEM}__queues`}
              rpType="cloudflare.queue"
              storageKey="table:queues"
              viewLabel="All queues"
              icon={Zap}
              list={queues}
              rowKey="queue_id"
              rowLabel={(q) => q.queue_name}
              columns={QUEUE_COLUMNS}
              emptyText="No queues."
              onRefresh={() => void queues.reload()}
              add={{
                label: "New queue",
                title: "New queue",
                render: (done) => (
                  <CfNameForm
                    label="Name"
                    placeholder="my-queue"
                    draft={draft}
                    onDone={done}
                    onSubmit={async (name) => {
                      await call(`${W}.createQueue`, { name });
                      await queues.reload();
                    }}
                  />
                ),
              }}
              remove={(q) => ({
                title: "Delete queue",
                message: `Delete queue ${q.queue_name}? This cannot be undone.`,
                run: async () => {
                  await call(`${W}.deleteQueue`, { queueId: q.queue_id });
                  await queues.reload();
                },
              })}
              renderDetail={(q, { askRemove }) => (
                <CfDetails>
                  <CfSection title="Queue" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                    <CfFacts
                      facts={[
                        ["Producers", q.producers_total_count ?? 0],
                        ["Consumers", q.consumers_total_count ?? 0],
                        ["Created", formatDate(q.created_on)],
                        ["Queue ID", q.queue_id],
                      ]}
                    />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}
        </CapabilityGate>
      </div>
      {discardModal}
    </div>
  );
}

/** A script's secrets (names only: Cloudflare never gives a value back) and settings. */
function WorkerDetail({ ctx, call, resourceId, worker, busy, error, clearError, runAction }: {
  ctx: AppletCtx;
  call: CfMethods["call"];
  resourceId: string;
  worker: CfWorkerScript;
  // The page's own, so that a refusal is told even after another Worker was opened.
  busy: boolean;
  error: string | null;
  clearError: () => void;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}) {
  const scriptName = worker.id;
  const settings = useCfDetail(ctx, () => call<{ settings: unknown }>(`${W}.getWorker`, { scriptName }));
  const secrets = useCfDetail(ctx, () => call<WorkerSecret[] | null>(`${W}.listWorkerSecrets`, { scriptName }));
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<WorkerSecret | null>(null);

  return (
    <CfDetails>
      <CfSection title="Script">
        <CfFacts
          facts={[
            ["Modified", formatDate(worker.modified_on)],
            ["Created", formatDate(worker.created_on)],
            ["Usage model", worker.usage_model],
            ["Handlers", worker.handlers?.join(", ")],
          ]}
        />
      </CfSection>
      <CfSection
        title="Secrets"
        actions={
          <Button size="sm" className={`${BEM}__add-secret`} onClick={() => { clearError(); setAdding(true); }} disabled={busy}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Add secret
          </Button>
        }
      >
        {secrets.error && <p role="alert" className="break-words text-destructive">{secrets.error}</p>}
        {!secrets.ready && !secrets.error && <CfLinesSkeleton label="Loading secrets" />}
        {secrets.ready && (
          <CfMiniList bem={`${BEM}__secrets`} emptyText="No secrets.">
            {(secrets.data ?? []).map((s) => (
              <li
                key={s.name}
                className={`${BEM}__secret flex items-center gap-2 py-1`}
                data-rp-id={s.name}
                data-rp-type="cloudflare.worker-secret"
                data-rp-label={s.name}
                data-rp-source={resourceId}
              >
                <span className="min-w-0 flex-1 break-words">{s.name}</span>
                <Button variant="ghost" size="sm" aria-label={`Delete secret ${s.name}`} title="Delete" onClick={() => setRemoving(s)} disabled={busy}>
                  <Trash2 size={13} />
                </Button>
              </li>
            ))}
          </CfMiniList>
        )}
      </CfSection>
      <CfSection title="Settings">
        {settings.error && <p role="alert" className="break-words text-destructive">{settings.error}</p>}
        {!settings.ready && !settings.error && <CfLinesSkeleton label="Loading settings" lines={5} />}
        {settings.ready && (
          <div className={`${BEM}__settings select-text overflow-auto whitespace-pre rounded-md border p-3`}>{JSON.stringify(settings.data?.settings, null, 2)}</div>
        )}
      </CfSection>

      {adding && (
        <SecretModal
          busy={busy}
          error={error}
          onClose={() => setAdding(false)}
          onSubmit={(name, text) =>
            void runAction(async () => {
              await call(`${W}.putWorkerSecret`, { scriptName, name, text });
              setAdding(false);
              await secrets.reload();
            })
          }
        />
      )}
      {removing && (
        <ConfirmModal
          title="Delete secret"
          message={`Delete secret ${removing.name} from ${scriptName}?`}
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            void runAction(async () => {
              await call(`${W}.deleteWorkerSecret`, { scriptName, name: removing.name });
              await secrets.reload();
            });
          }}
        />
      )}
    </CfDetails>
  );
}

function SecretModal({ busy, error, onClose, onSubmit }: {
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (name: string, text: string) => void;
}) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  return (
    <Modal open onClose={onClose} size="sm" className={`${BEM}__secret-modal`}>
      <Modal.Header>Add Worker secret</Modal.Header>
      <Modal.Body>
        <div className="space-y-1.5">
          <Label>Name</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="API_KEY" autoFocus />
        </div>
        <div className="space-y-1.5">
          <Label>Value</Label>
          <Input type="password" value={text} onChange={(e) => setText(e.target.value)} placeholder="secret value" />
        </div>
        {error && <p role="alert" className="break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1" disabled={busy || !name.trim() || !text} onClick={() => onSubmit(name.trim(), text)}>
          Save
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
