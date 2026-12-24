// Zero Trust Access: Applications (+ policies) | Service Tokens.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from "@rightplace/ui";
import { ArrowLeft, Plus, RefreshCw } from "lucide-react";
import { CfTable } from "../../cloudflare/components/CfTable.js";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { useAsyncAction, useCfMethods } from "../../cloudflare/components/useCfMethods.js";
import type { CfAccessApp, CfAccessPolicy, CfServiceToken } from "../../cloudflare/lib/types.js";

const S = "@rightplace/cloudflare-security";

type Section = "apps" | "tokens";

export default function SecurityPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, runAction } = useAsyncAction();
  const [section, setSection] = useState<Section>("apps");

  const [apps, setApps] = useState<CfAccessApp[]>([]);
  const [tokens, setTokens] = useState<CfServiceToken[]>([]);
  const [app, setApp] = useState<CfAccessApp | null>(null);
  const [policies, setPolicies] = useState<CfAccessPolicy[]>([]);

  const [appModal, setAppModal] = useState(false);
  const [policyModal, setPolicyModal] = useState<{ open: boolean; policy?: CfAccessPolicy }>({ open: false });
  const [confirm, setConfirm] = useState<null | { title: string; message: string; run: () => Promise<void> }>(null);

  const load = useCallback(
    (s: Section) =>
      runAction(async () => {
        if (s === "apps") setApps(await call<CfAccessApp[]>(`${S}.listAccessApps`));
        if (s === "tokens") setTokens(await call<CfServiceToken[]>(`${S}.listServiceTokens`));
      }),
    [call, runAction],
  );

  useEffect(() => {
    void load(section);
  }, [load, section]);

  // The app opened last. Policies of another app are never shown under it.
  const openedApp = useRef("");

  const openApp = (a: CfAccessApp) =>
    runAction(async () => {
      openedApp.current = a.id;
      setApp(a);
      setPolicies([]);
      const listed = await call<CfAccessPolicy[]>(`${S}.listAccessPolicies`, { appId: a.id });
      if (openedApp.current === a.id) setPolicies(listed ?? []);
    });

  const reloadPolicies = (appId: string) =>
    runAction(async () => {
      const listed = await call<CfAccessPolicy[]>(`${S}.listAccessPolicies`, { appId });
      if (openedApp.current === appId) setPolicies(listed ?? []);
    });

  return (
    <div className="comp-cloudflare-security flex h-full flex-col overflow-hidden">
      <div
        className="comp-cloudflare-security__toolbar flex items-center gap-1 border-b px-3"
        style={{ height: "var(--toolbar-height)" }}
      >
        {(["apps", "tokens"] as Section[]).map((s) => (
          <button
            key={s}
            className={`comp-cloudflare-security__section-tab rounded px-2 py-1 ${section === s ? "bg-muted font-medium" : "opacity-70"}`}
            onClick={() => {
              setSection(s);
              setApp(null);
            }}
          >
            {s === "apps" ? "Applications" : "Service Tokens"}
          </button>
        ))}
        <div className="flex-1" />
        {section === "apps" && !app && (
          <Button size="sm" onClick={() => setAppModal(true)} disabled={busy}>
            <Plus className="mr-1 h-3.5 w-3.5" /> New app
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => void load(section)} disabled={busy}>
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {error && <p className="mx-3 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}

      <div className="comp-cloudflare-security__content min-h-0 flex-1 overflow-auto">
        <CapabilityGate ctx={ctx} area="access" label="Zero Trust Access">
          {section === "apps" && !app && (
            <CfTable<CfAccessApp>
              bem="comp-cloudflare-security__apps"
              rpType="cloudflare.access-app"
              resourceId={resourceId}
              rows={apps}
              rowId={(a) => a.id}
              rowLabel={(a) => a.name}
              onRowClick={openApp}
              emptyText="No Access applications."
              columns={[
                { key: "name", label: "Application", render: (a) => <span className="font-medium">{a.name}</span> },
                { key: "domain", label: "Domain", render: (a) => a.domain },
                { key: "type", label: "Type", render: (a) => a.type ?? "" },
                { key: "session", label: "Session", render: (a) => a.session_duration ?? "" },
              ]}
              actions={(a) => (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      title: "Delete Access app",
                      message: `Delete ${a.name}? This removes its protection.`,
                      run: async () => {
                        await call(`${S}.deleteAccessApp`, { appId: a.id });
                        await load("apps");
                      },
                    })
                  }
                >
                  Delete
                </Button>
              )}
            />
          )}

          {section === "apps" && app && (
            <div className="flex flex-col gap-2 p-3">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setApp(null)}>
                  <ArrowLeft className="mr-1 h-3.5 w-3.5" /> Applications
                </Button>
                <span className="font-medium">{app.name}</span>
                <span className="opacity-70">{app.domain}</span>
                <div className="flex-1" />
                <Button size="sm" onClick={() => setPolicyModal({ open: true })} disabled={busy}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> New policy
                </Button>
              </div>
              <CfTable<CfAccessPolicy>
                bem="comp-cloudflare-security__policies"
                rpType="cloudflare.access-policy"
                resourceId={resourceId}
                rows={policies}
                rowId={(p) => p.id}
                rowLabel={(p) => p.name}
                onRowClick={(p) => setPolicyModal({ open: true, policy: p })}
                emptyText="No policies."
                columns={[
                  { key: "name", label: "Policy", render: (p) => <span className="font-medium">{p.name}</span> },
                  { key: "decision", label: "Decision", render: (p) => p.decision },
                  { key: "precedence", label: "Precedence", render: (p) => p.precedence ?? "" },
                ]}
                actions={(p) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      setConfirm({
                        title: "Delete policy",
                        message: `Delete policy ${p.name}?`,
                        run: async () => {
                          await call(`${S}.deleteAccessPolicy`, { appId: app.id, policyId: p.id });
                          await reloadPolicies(app.id);
                        },
                      })
                    }
                  >
                    Delete
                  </Button>
                )}
              />
            </div>
          )}

          {section === "tokens" && (
            <CfTable<CfServiceToken>
              bem="comp-cloudflare-security__tokens"
              rpType="cloudflare.service-token"
              resourceId={resourceId}
              rows={tokens}
              rowId={(t) => t.id}
              rowLabel={(t) => t.name}
              emptyText="No service tokens."
              columns={[
                { key: "name", label: "Name", render: (t) => <span className="font-medium">{t.name}</span> },
                { key: "client", label: "Client ID", render: (t) => t.client_id },
                { key: "expires", label: "Expires", render: (t) => t.expires_at ?? "" },
              ]}
            />
          )}
        </CapabilityGate>
      </div>

      {appModal && (
        <AppModal
          busy={busy}
          onClose={() => setAppModal(false)}
          onSubmit={(name, domain) =>
            void runAction(async () => {
              await call(`${S}.createAccessApp`, { app: { name, domain } });
              setAppModal(false);
              await load("apps");
            })
          }
        />
      )}

      {policyModal.open && app && (
        <PolicyModal
          policy={policyModal.policy}
          busy={busy}
          onClose={() => setPolicyModal({ open: false })}
          onSubmit={(policy) =>
            void runAction(async () => {
              if (policyModal.policy) {
                await call(`${S}.updateAccessPolicy`, { appId: app.id, policyId: policyModal.policy.id, policy });
              } else {
                await call(`${S}.createAccessPolicy`, { appId: app.id, policy });
              }
              setPolicyModal({ open: false });
              await reloadPolicies(app.id);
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

function AppModal({
  busy,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  onClose: () => void;
  onSubmit: (name: string, domain: string) => void;
}) {
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-security__app-modal">
      <Modal.Header>New Access application</Modal.Header>
      <Modal.Body>
        <div className="space-y-1.5">
          <Label>Name</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Admin portal" autoFocus />
        </div>
        <div className="space-y-1.5">
          <Label>Domain</Label>
          <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="admin.example.com" />
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1" disabled={busy || !name.trim() || !domain.trim()} onClick={() => onSubmit(name.trim(), domain.trim())}>
          Create
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

const DECISIONS = ["allow", "deny", "bypass", "non_identity"];

function PolicyModal({
  policy,
  busy,
  onClose,
  onSubmit,
}: {
  policy?: CfAccessPolicy;
  busy: boolean;
  onClose: () => void;
  onSubmit: (policy: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(policy?.name ?? "");
  const [decision, setDecision] = useState(policy?.decision ?? "allow");
  const [includeText, setIncludeText] = useState(
    JSON.stringify(policy?.include ?? [{ email_domain: { domain: "example.com" } }], null, 2),
  );
  const [parseError, setParseError] = useState<string | null>(null);

  const submit = () => {
    let include: unknown;
    try {
      include = JSON.parse(includeText);
    } catch (e) {
      setParseError(String(e instanceof Error ? e.message : e));
      return;
    }
    onSubmit({ name: name.trim(), decision, include });
  };

  return (
    <Modal open onClose={onClose} size="md" className="comp-cloudflare-security__policy-modal">
      <Modal.Header>{policy ? "Edit policy" : "New policy"}</Modal.Header>
      <Modal.Body>
        <div className="flex gap-3">
          <div className="flex-1 space-y-1.5">
            <Label>Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Allow team" autoFocus />
          </div>
          <div className="w-40 space-y-1.5">
            <Label>Decision</Label>
            <Select value={decision} onValueChange={setDecision}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DECISIONS.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Include rules (JSON)</Label>
          <Textarea
            rows={8}
            value={includeText}
            onChange={(e) => {
              setIncludeText(e.target.value);
              setParseError(null);
            }}
            placeholder='[{"email_domain":{"domain":"example.com"}}]'
          />
          {parseError && <p className="text-destructive">{parseError}</p>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1" disabled={busy || !name.trim()} onClick={submit}>
          {policy ? "Save" : "Create"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
