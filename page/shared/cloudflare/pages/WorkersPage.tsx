// Three sections behind tabs: Workers | Pages (and the deployments of one project) | Queues.

import { useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal } from "@rightplace/ui";
import { FileCode, Layers, ListTree, Loader2, Plus, Rocket, Trash2, Zap } from "lucide-react";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfDetails, CfFacts, CfMiniList, CfNameForm, CfSection, DeleteButton } from "../../cloudflare/components/CfDrawer.js";
import { CfCrumb, CfError, CfPageBar, CfTabs } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { dateColumn, formatDate, numberColumn, pickColumn, textColumn } from "../../cloudflare/components/columns.js";
import { useCfDetail, useCfList } from "../../cloudflare/components/useCfData.js";
import { useAsyncAction, useCfMethods, type CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import type { CfCapabilityArea, CfPagesProject, CfQueue, CfWorkerScript } from "../../cloudflare/lib/types.js";

const W = "@rightplace/cloudflare-workers";
const BEM = "comp-cloudflare-workers";

type Section = "workers" | "pages" | "queues";
const SECTIONS: Array<{ id: Section; label: string; area: CfCapabilityArea }> = [
  { id: "workers", label: "Workers", area: "workers" },
  { id: "pages", label: "Pages", area: "pages" },
  { id: "queues", label: "Queues", area: "queues" },
];

interface WorkerSecret {
  name: string;
}
interface PagesDeployment {
  id: string;
  created_on?: string;
  url?: string;
  environment?: string;
}

const PROJECT_COLUMNS = [
  textColumn<CfPagesProject>("name", "Project", (p) => p.name, { width: 260, minWidth: 160 }),
  textColumn<CfPagesProject>("subdomain", "Subdomain", (p) => p.subdomain, { width: 260 }),
  dateColumn<CfPagesProject>("latest", "Latest deploy", (p) => p.latest_deployment?.created_on),
];
const QUEUE_COLUMNS = [
  textColumn<CfQueue>("name", "Queue", (q) => q.queue_name, { width: 280, minWidth: 160 }),
  numberColumn<CfQueue>("producers", "Producers", (q) => q.producers_total_count ?? 0),
  numberColumn<CfQueue>("consumers", "Consumers", (q) => q.consumers_total_count ?? 0),
];

export default function WorkersPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const { draft, discardModal } = useDraftGuard();
  const [section, setSection] = useState<Section>("workers");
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
            const res = await call<{ result?: PagesDeployment[] } | PagesDeployment[]>(`${W}.listPagesDeployments`, { projectName });
            return Array.isArray(res) ? res : res?.result;
          }
        : null,
    [call, projectName],
  );
  const workers = useCfList(ctx, load.workers);
  const projects = useCfList(ctx, load.pages, !project);
  const queues = useCfList(ctx, load.queues);
  const deployments = useCfList(ctx, loadDeployments);

  const workerColumns = useMemo(
    () => [
      textColumn<CfWorkerScript>("name", "Script", (w) => w.id, { width: 280, minWidth: 160 }),
      dateColumn<CfWorkerScript>("modified", "Modified", (w) => w.modified_on),
      pickColumn("usage", "Usage model", workers.rows, (w) => w.usage_model),
    ],
    [workers.rows],
  );
  const deploymentColumns = useMemo(
    () => [
      textColumn<PagesDeployment>("id", "Deployment", (d) => d.id, { width: 180, cell: ({ value }) => String(value).slice(0, 8) }),
      dateColumn<PagesDeployment>("created", "Created", (d) => d.created_on),
      textColumn<PagesDeployment>("url", "URL", (d) => d.url, { width: 360 }),
    ],
    [deployments.rows],
  );

  const { area, label: areaLabel } = SECTIONS.find((s) => s.id === section)!;
  const listed = project ? deployments : { workers, pages: projects, queues }[section];
  const clearError = () => setError(null);
  const shared = { ctx, resourceId, busy, runAction, draft, clearError };
  const go = (move: () => void) => draft.guard(() => { clearError(); move(); });

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
      <CfPageBar bem={BEM}>
        {project ? (
          <CfCrumb bem={BEM} back="Pages" title={project.name} onBack={() => go(() => setProject(null))} />
        ) : (
          <CfTabs bem={BEM} tabs={SECTIONS} value={section} onChange={(next) => go(() => setSection(next))} />
        )}
      </CfPageBar>
      <CfError>{error ?? listed.error}</CfError>

      <div className={`${BEM}__content min-h-0 flex-1`}>
        <CapabilityGate ctx={ctx} area={area} label={areaLabel}>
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
              onRefresh={() => void workers.reload(() => call(`${W}.syncWorkers`))}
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
              columns={PROJECT_COLUMNS}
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
            <CfRecordsView<PagesDeployment>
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
                    <CfFacts facts={[["Created", formatDate(d.created_on)], ["URL", d.url], ["Environment", d.environment], ["Deployment ID", d.id]]} />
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
        {!secrets.ready && !secrets.error && <Loader2 size={14} className="animate-spin opacity-70" />}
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
        {!settings.ready && !settings.error && <Loader2 size={14} className="animate-spin opacity-70" />}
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
