// Zero Trust Access: Applications (and the policies of one) | Service Tokens.

import { useCallback, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from "@rightplace/ui";
import { AppWindow, KeyRound, ListTree, ShieldCheck } from "lucide-react";
import { CapabilityGate } from "../../cloudflare/components/CapabilityGate.js";
import { CfDetails, CfFacts, CfField, CfForm, CfSection, DeleteButton, EditButton } from "../../cloudflare/components/CfDrawer.js";
import { CfCrumb, CfPageBar, CfTabs } from "../../cloudflare/components/CfPageBar.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { dateColumn, formatDate, numberColumn, pickColumn, textColumn } from "../../cloudflare/components/columns.js";
import { useCfList } from "../../cloudflare/components/useCfData.js";
import { useAsyncAction, useCfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDraftGuard, type DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import type { CfAccessApp, CfAccessPolicy, CfServiceToken } from "../../cloudflare/lib/types.js";

const S = "@rightplace/cloudflare-security";
const BEM = "comp-cloudflare-security";

type Section = "apps" | "tokens";
const SECTIONS = [
  { id: "apps", label: "Applications" },
  { id: "tokens", label: "Service Tokens" },
] as const;

const TOKEN_COLUMNS = [
  textColumn<CfServiceToken>("name", "Name", (t) => t.name, { width: 240, minWidth: 140 }),
  textColumn<CfServiceToken>("client", "Client ID", (t) => t.client_id, { width: 320 }),
  dateColumn<CfServiceToken>("expires", "Expires", (t) => t.expires_at),
  dateColumn<CfServiceToken>("used", "Last used", (t) => t.last_seen_at),
  dateColumn<CfServiceToken>("created", "Created", (t) => t.created_at),
];

export default function SecurityPage({ ctx }: { ctx: AppletCtx }) {
  const { resourceId, call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const clearError = useCallback(() => setError(null), [setError]);
  const { draft, discardModal } = useDraftGuard();
  const [section, setSection] = useState<Section>("apps");
  const [opened, setOpened] = useState<CfAccessApp | null>(null);

  const loadApps = useMemo(() => (section === "apps" ? () => call<CfAccessApp[]>(`${S}.listAccessApps`) : null), [call, section]);
  const loadTokens = useMemo(() => (section === "tokens" ? () => call<CfServiceToken[]>(`${S}.listServiceTokens`) : null), [call, section]);
  const appId = opened?.id;
  const loadPolicies = useMemo(
    () => (appId ? () => call<CfAccessPolicy[]>(`${S}.listAccessPolicies`, { appId }) : null),
    [call, appId],
  );
  const apps = useCfList(ctx, loadApps, !opened);
  const tokens = useCfList(ctx, loadTokens);
  const policies = useCfList(ctx, loadPolicies);
  const app = opened && (apps.rows.find((a) => a.id === opened.id) ?? opened);

  const appColumns = useMemo(
    () => [
      textColumn<CfAccessApp>("name", "Application", (a) => a.name, { width: 260, minWidth: 160 }),
      textColumn<CfAccessApp>("domain", "Domain", (a) => a.domain, { width: 280 }),
      pickColumn("type", "Type", apps.rows, (a) => a.type),
      pickColumn("session", "Session", apps.rows, (a) => a.session_duration),
      numberColumn<CfAccessApp>("policies", "Policies", (a) => a.policies?.length),
      dateColumn<CfAccessApp>("updated", "Changed", (a) => a.updated_at),
      dateColumn<CfAccessApp>("created", "Created", (a) => a.created_at),
    ],
    [apps.rows],
  );
  const policyColumns = useMemo(
    () => [
      textColumn<CfAccessPolicy>("name", "Policy", (p) => p.name, { width: 280, minWidth: 160 }),
      pickColumn("decision", "Decision", policies.rows, (p) => p.decision),
      numberColumn<CfAccessPolicy>("precedence", "Precedence", (p) => p.precedence),
    ],
    [policies.rows],
  );

  const go = (move: () => void) => draft.guard(() => { clearError(); move(); });
  const listed = app ? policies : section === "apps" ? apps : tokens;

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden bg-background`}>
      <CfPageBar bem={BEM}>
        {app ? (
          <CfCrumb bem={BEM} back="Applications" title={app.name} note={app.domain} onBack={() => go(() => setOpened(null))} />
        ) : (
          <CfTabs bem={BEM} tabs={SECTIONS} value={section} onChange={(next) => go(() => setSection(next))} />
        )}
      </CfPageBar>

      <div className={`${BEM}__content min-h-0 flex-1`}>
        <CapabilityGate ctx={ctx} area="access" label="Zero Trust Access" error={error ?? listed.error}>
          {section === "apps" && !app && (
            <CfRecordsView<CfAccessApp>
              ctx={ctx}
              bem={`${BEM}__apps`}
              rpType="cloudflare.access-app"
              resourceId={resourceId}
              storageKey="table:access-apps"
              viewLabel="All applications"
              icon={AppWindow}
              list={apps}
              rowKey="id"
              rowLabel={(a) => a.name}
              columns={appColumns}
              emptyText="No Access applications."
              busy={busy}
              runAction={runAction}
              draft={draft}
              clearError={clearError}
              onRefresh={() => void apps.reload()}
              child={{ label: "Policies", open: (a) => go(() => setOpened(a)) }}
              add={{
                label: "New app",
                title: "New Access application",
                render: (done) => (
                  <AppForm
                    draft={draft}
                    onDone={done}
                    onSubmit={async (name, domain) => {
                      await call(`${S}.createAccessApp`, { app: { name, domain } });
                      await apps.reload();
                    }}
                  />
                ),
              }}
              remove={(a) => ({
                title: "Delete Access app",
                message: `Delete ${a.name}? This removes its protection.`,
                run: async () => {
                  await call(`${S}.deleteAccessApp`, { appId: a.id });
                  await apps.reload();
                },
              })}
              renderDetail={(a, { askRemove }) => (
                <CfDetails>
                  <CfSection>
                    <Button size="sm" className={`${BEM}__open-policies gap-1.5`} onClick={() => go(() => setOpened(a))}>
                      <ListTree size={14} /> Policies
                    </Button>
                  </CfSection>
                  <CfSection title="Application" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                    <CfFacts
                      facts={[
                        ["Domain", a.domain],
                        ["Type", a.type],
                        ["Session", a.session_duration],
                        ["Created", formatDate(a.created_at)],
                        ["App ID", a.id],
                      ]}
                    />
                  </CfSection>
                </CfDetails>
              )}
            />
          )}

          {section === "apps" && app && (
            <CfRecordsView<CfAccessPolicy>
              ctx={ctx}
              bem={`${BEM}__policies`}
              rpType="cloudflare.access-policy"
              resourceId={resourceId}
              storageKey={`table:policies:${app.id}`}
              viewLabel="All policies"
              icon={ShieldCheck}
              list={policies}
              rowKey="id"
              rowLabel={(p) => p.name}
              columns={policyColumns}
              emptyText="No policies."
              busy={busy}
              runAction={runAction}
              draft={draft}
              clearError={clearError}
              onRefresh={() => void policies.reload()}
              add={{
                label: "New policy",
                title: "New policy",
                render: (done) => (
                  <PolicyForm
                    draft={draft}
                    onDone={done}
                    onSubmit={async (policy) => {
                      await call(`${S}.createAccessPolicy`, { appId: app.id, policy });
                      await policies.reload();
                    }}
                  />
                ),
              }}
              remove={(p) => ({
                title: "Delete policy",
                message: `Delete policy ${p.name}?`,
                run: async () => {
                  await call(`${S}.deleteAccessPolicy`, { appId: app.id, policyId: p.id });
                  await policies.reload();
                },
              })}
              renderDetail={(p, { askRemove }) => (
                <PolicyDetail
                  policy={p}
                  busy={busy}
                  draft={draft}
                  onRemove={askRemove}
                  onSave={async (policy) => {
                    await call(`${S}.updateAccessPolicy`, { appId: app.id, policyId: p.id, policy });
                    await policies.reload();
                  }}
                />
              )}
            />
          )}

          {section === "tokens" && (
            <CfRecordsView<CfServiceToken>
              ctx={ctx}
              bem={`${BEM}__tokens`}
              rpType="cloudflare.service-token"
              resourceId={resourceId}
              storageKey="table:service-tokens"
              viewLabel="All service tokens"
              icon={KeyRound}
              list={tokens}
              rowKey="id"
              rowLabel={(t) => t.name}
              columns={TOKEN_COLUMNS}
              emptyText="No service tokens."
              busy={busy}
              runAction={runAction}
              draft={draft}
              clearError={clearError}
              onRefresh={() => void tokens.reload()}
              renderDetail={(t) => (
                <CfDetails>
                  <CfSection title="Service token">
                    <CfFacts facts={[["Client ID", t.client_id], ["Created", formatDate(t.created_at)], ["Expires", formatDate(t.expires_at)], ["Token ID", t.id]]} />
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

function AppForm({ draft, onDone, onSubmit }: { draft: DraftGuard; onDone: () => void; onSubmit: (name: string, domain: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  return (
    <CfForm submitLabel="Create" valid={!!name.trim() && !!domain.trim()} dirty={!!name || !!domain} draft={draft} onDone={onDone} onSubmit={() => onSubmit(name.trim(), domain.trim())}>
      <CfField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Admin portal" autoFocus />
      </CfField>
      <CfField label="Domain">
        <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="admin.example.com" />
      </CfField>
    </CfForm>
  );
}

function PolicyDetail({ policy, busy, draft, onSave, onRemove }: {
  policy: CfAccessPolicy;
  busy: boolean;
  draft: DraftGuard;
  onSave: (policy: Record<string, unknown>) => Promise<void>;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) return <PolicyForm policy={policy} draft={draft} onDone={() => setEditing(false)} onSubmit={onSave} />;
  const rules = (list?: unknown[]) => (list?.length ? JSON.stringify(list, null, 2) : undefined);
  return (
    <CfDetails>
      <CfSection
        title="Policy"
        actions={
          <>
            <EditButton disabled={busy} onClick={() => setEditing(true)} />
            <DeleteButton disabled={busy} onClick={onRemove} />
          </>
        }
      >
        <CfFacts
          facts={[
            ["Decision", policy.decision],
            ["Precedence", policy.precedence],
            ["Include", rules(policy.include)],
            ["Exclude", rules(policy.exclude)],
            ["Require", rules(policy.require)],
          ]}
        />
      </CfSection>
    </CfDetails>
  );
}

const DECISIONS = ["allow", "deny", "bypass", "non_identity"];

function PolicyForm({ policy, draft, onDone, onSubmit }: {
  policy?: CfAccessPolicy;
  draft: DraftGuard;
  onDone: () => void;
  onSubmit: (policy: Record<string, unknown>) => Promise<void>;
}) {
  const now = {
    name: policy?.name ?? "",
    decision: policy?.decision ?? "allow",
    include: JSON.stringify(policy?.include ?? [{ email_domain: { domain: "example.com" } }], null, 2),
  };
  const [initial] = useState(now);
  const [name, setName] = useState(initial.name);
  const [decision, setDecision] = useState(initial.decision);
  const [includeText, setIncludeText] = useState(initial.include);
  return (
    <CfForm
      submitLabel={policy ? "Save" : "Create"}
      valid={!!name.trim()}
      dirty={name !== initial.name || decision !== initial.decision || includeText !== initial.include}
      draft={draft}
      changedElsewhere={JSON.stringify(now) !== JSON.stringify(initial) && "policy"}
      onDone={onDone}
      onSubmit={async () => {
        const include: unknown = JSON.parse(includeText); // its message is shown in the form
        await onSubmit({ name: name.trim(), decision, include });
      }}
    >
      <CfField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Allow team" autoFocus />
      </CfField>
      <CfField label="Decision">
        <Select value={decision} onValueChange={setDecision}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DECISIONS.map((d) => (
              <SelectItem key={d} value={d}>{d}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CfField>
      <CfField label="Include rules (JSON)">
        <Textarea rows={12} value={includeText} onChange={(e) => setIncludeText(e.target.value)} placeholder='[{"email_domain":{"domain":"example.com"}}]' />
      </CfField>
    </CfForm>
  );
}
