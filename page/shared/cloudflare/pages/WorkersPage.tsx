// Three sections behind a toggle: Workers | Pages | Queues.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal } from "@rightplace/ui";
import { ArrowLeft, Plus, RefreshCw } from "lucide-react";
import { CfTable } from "../../cloudflare/components/CfTable.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { NamePromptModal } from "../../cloudflare/components/NamePromptModal.js";
import { useAsyncAction, useCfMethods } from "../../cloudflare/components/useCfMethods.js";
import type { CfCapabilityArea, CfPagesProject, CfQueue, CfWorkerScript } from "../../cloudflare/lib/types.js";

const W = "@rightplace/cloudflare-workers";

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
}

export default function WorkersPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, runAction } = useAsyncAction();
  const [section, setSection] = useState<Section>("workers");

  const [workers, setWorkers] = useState<CfWorkerScript[]>([]);
  const [pages, setPages] = useState<CfPagesProject[]>([]);
  const [queues, setQueues] = useState<CfQueue[]>([]);

  const [worker, setWorker] = useState<CfWorkerScript | null>(null);
  const [workerSettings, setWorkerSettings] = useState<unknown>(null);
  const [secrets, setSecrets] = useState<WorkerSecret[]>([]);
  const [secretModal, setSecretModal] = useState(false);

  const [pagesProject, setPagesProject] = useState<CfPagesProject | null>(null);
  const [deployments, setDeployments] = useState<PagesDeployment[]>([]);

  const [createQueueModal, setCreateQueueModal] = useState(false);
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);

  const load = useCallback(
    (s: Section, sync = false) =>
      runAction(async () => {
        if (s === "workers") {
          if (sync) await call(`${W}.syncWorkers`);
          setWorkers(await call<CfWorkerScript[]>(`${W}.listWorkers`));
        }
        if (s === "pages") setPages(await call<CfPagesProject[]>(`${W}.listPagesProjects`));
        if (s === "queues") setQueues(await call<CfQueue[]>(`${W}.listQueues`));
      }),
    [call, runAction],
  );

  useEffect(() => {
    void load(section);
  }, [load, section]);

  // What was opened last. An answer for anything else is dropped, so nothing shows under another name.
  const opened = useRef("");

  const openWorker = (w: CfWorkerScript) =>
    runAction(async () => {
      opened.current = w.id;
      setWorker(w);
      setWorkerSettings(null);
      setSecrets([]);
      const res = await call<{ settings: unknown }>(`${W}.getWorker`, { scriptName: w.id });
      if (opened.current !== w.id) return;
      setWorkerSettings(res.settings);
      const listed = await call<WorkerSecret[]>(`${W}.listWorkerSecrets`, { scriptName: w.id });
      if (opened.current === w.id) setSecrets(listed ?? []);
    });

  const reloadSecrets = (scriptName: string) =>
    runAction(async () => {
      const listed = await call<WorkerSecret[]>(`${W}.listWorkerSecrets`, { scriptName });
      if (opened.current === scriptName) setSecrets(listed ?? []);
    });

  const openPagesProject = (p: CfPagesProject) =>
    runAction(async () => {
      opened.current = p.name;
      setPagesProject(p);
      setDeployments([]);
      const res = await call<{ result?: PagesDeployment[] } | PagesDeployment[]>(`${W}.listPagesDeployments`, {
        projectName: p.name,
      });
      if (opened.current !== p.name) return;
      setDeployments(Array.isArray(res) ? res : (res.result ?? []));
    });

  const activeArea = SECTIONS.find((s) => s.id === section)!.area;

  return (
    <div className="comp-cloudflare-workers flex h-full flex-col overflow-hidden">
      <div
        className="comp-cloudflare-workers__toolbar flex items-center gap-1 border-b px-3"
        style={{ height: "var(--toolbar-height)" }}
      >
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className={`comp-cloudflare-workers__section-tab rounded px-2 py-1 ${section === s.id ? "bg-muted font-medium" : "opacity-70"}`}
            onClick={() => {
              setSection(s.id);
              setWorker(null);
              setPagesProject(null);
            }}
          >
            {s.label}
          </button>
        ))}
        <div className="flex-1" />
        {section === "queues" && (
          <Button size="sm" onClick={() => setCreateQueueModal(true)} disabled={busy}>
            <Plus className="mr-1 h-3.5 w-3.5" /> New queue
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void load(section, section === "workers")}
          disabled={busy}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {error && <p className="mx-3 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}

      <div className="comp-cloudflare-workers__content min-h-0 flex-1 overflow-auto">
        <CapabilityGate ctx={ctx} area={activeArea} label={SECTIONS.find((s) => s.id === section)!.label}>
          {section === "workers" && !worker && (
            <CfTable<CfWorkerScript>
              bem="comp-cloudflare-workers__scripts"
              rpType="cloudflare.worker"
              resourceId={resourceId}
              rows={workers}
              rowId={(w) => w.id}
              rowLabel={(w) => w.id}
              onRowClick={openWorker}
              emptyText="No Workers. Deploy with wrangler; this view inspects scripts + manages secrets."
              columns={[
                { key: "name", label: "Script", render: (w) => <span className="font-medium">{w.id}</span> },
                { key: "modified", label: "Modified", render: (w) => w.modified_on ?? "" },
                { key: "usage", label: "Usage model", render: (w) => w.usage_model ?? "" },
              ]}
            />
          )}

          {section === "workers" && worker && (
            <div className="comp-cloudflare-workers__detail flex flex-col gap-3 p-3">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setWorker(null)}>
                  <ArrowLeft className="mr-1 h-3.5 w-3.5" /> Workers
                </Button>
                <span className="font-medium">{worker.id}</span>
              </div>

              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h4 className="font-medium">Secrets</h4>
                  <Button size="sm" onClick={() => setSecretModal(true)} disabled={busy}>
                    <Plus className="mr-1 h-3.5 w-3.5" /> Add secret
                  </Button>
                </div>
                <CfTable<WorkerSecret>
                  bem="comp-cloudflare-workers__secrets"
                  rpType="cloudflare.worker-secret"
                  resourceId={resourceId}
                  rows={secrets}
                  rowId={(s) => s.name}
                  rowLabel={(s) => s.name}
                  emptyText="No secrets."
                  columns={[{ key: "name", label: "Name", render: (s) => s.name }]}
                  actions={(s) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          title: "Delete secret",
                          message: `Delete secret ${s.name} from ${worker.id}?`,
                          run: async () => {
                            await call(`${W}.deleteWorkerSecret`, { scriptName: worker.id, name: s.name });
                            await reloadSecrets(worker.id);
                          },
                        })
                      }
                    >
                      Delete
                    </Button>
                  )}
                />
              </div>

              <div className="space-y-1">
                <h4 className="font-medium">Settings</h4>
                <pre className="comp-cloudflare-workers__settings overflow-auto rounded-md border p-3">
                  {JSON.stringify(workerSettings, null, 2)}
                </pre>
              </div>
            </div>
          )}

          {section === "pages" && !pagesProject && (
            <CfTable<CfPagesProject>
              bem="comp-cloudflare-workers__pages"
              rpType="cloudflare.pages-project"
              resourceId={resourceId}
              rows={pages}
              rowId={(p) => p.id}
              rowLabel={(p) => p.name}
              onRowClick={openPagesProject}
              emptyText="No Pages projects."
              columns={[
                { key: "name", label: "Project", render: (p) => <span className="font-medium">{p.name}</span> },
                { key: "subdomain", label: "Subdomain", render: (p) => p.subdomain },
                { key: "latest", label: "Latest deploy", render: (p) => p.latest_deployment?.created_on ?? "" },
              ]}
            />
          )}

          {section === "pages" && pagesProject && (
            <div className="flex flex-col gap-2 p-3">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setPagesProject(null)}>
                  <ArrowLeft className="mr-1 h-3.5 w-3.5" /> Pages
                </Button>
                <span className="font-medium">{pagesProject.name}</span>
              </div>
              <CfTable<PagesDeployment>
                bem="comp-cloudflare-workers__deployments"
                rpType="cloudflare.pages-deployment"
                resourceId={resourceId}
                rows={deployments}
                rowId={(d) => d.id}
                rowLabel={(d) => d.id}
                emptyText="No deployments."
                columns={[
                  { key: "id", label: "Deployment", render: (d) => d.id.slice(0, 8) },
                  { key: "created", label: "Created", render: (d) => d.created_on ?? "" },
                  { key: "url", label: "URL", render: (d) => d.url ?? "" },
                ]}
              />
            </div>
          )}

          {section === "queues" && (
            <CfTable<CfQueue>
              bem="comp-cloudflare-workers__queues"
              rpType="cloudflare.queue"
              resourceId={resourceId}
              rows={queues}
              rowId={(q) => q.queue_id}
              rowLabel={(q) => q.queue_name}
              emptyText="No queues."
              columns={[
                { key: "name", label: "Queue", render: (q) => <span className="font-medium">{q.queue_name}</span> },
                { key: "producers", label: "Producers", render: (q) => q.producers_total_count ?? 0 },
                { key: "consumers", label: "Consumers", render: (q) => q.consumers_total_count ?? 0 },
              ]}
              actions={(q) => (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      title: "Delete queue",
                      message: `Delete queue ${q.queue_name}? This cannot be undone.`,
                      run: async () => {
                        await call(`${W}.deleteQueue`, { queueId: q.queue_id });
                        await load("queues");
                      },
                    })
                  }
                >
                  Delete
                </Button>
              )}
            />
          )}
        </CapabilityGate>
      </div>

      {secretModal && worker && (
        <SecretModal
          busy={busy}
          onClose={() => setSecretModal(false)}
          onSubmit={(name, text) =>
            runAction(async () => {
              await call(`${W}.putWorkerSecret`, { scriptName: worker.id, name, text });
              setSecretModal(false);
              await reloadSecrets(worker.id);
            })
          }
        />
      )}

      {createQueueModal && (
        <NamePromptModal
          title="New queue"
          label="Name"
          placeholder="my-queue"
          busy={busy}
          onClose={() => setCreateQueueModal(false)}
          onSubmit={(name) =>
            void runAction(async () => {
              await call(`${W}.createQueue`, { name });
              setCreateQueueModal(false);
              await load("queues");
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
  );
}

function SecretModal({
  busy,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  onClose: () => void;
  onSubmit: (name: string, text: string) => void;
}) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-workers__secret-modal">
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
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="lg"
          className="flex-1"
          disabled={busy || !name.trim() || !text}
          onClick={() => onSubmit(name.trim(), text)}
        >
          Save
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
