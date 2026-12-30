// Manage account (owner, 2026-12-30; mockup approved): what is connected, what is missing with the one button that
// helps, and the list of what the connection can open. A window over the Overview, and the Account page of the settings.

import { useState, type ReactNode } from "react";
import { Button, Input, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import { AlertTriangle, Check, CircleHelp, Cloud, Lock, RefreshCw } from "lucide-react";
import { CfLinesSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import type { Account, AccountStatus } from "./useAccount.js";

const BEM = "comp-cloudflare-account";

const STATUS: Record<AccountStatus, string> = {
  loading: "Checking…", connected: "Connected", auth_expired: "Signed out by Cloudflare", disconnected: "Not connected", error: "Could not be checked",
};

export function AccountSelect({ account, className = "" }: { account: Account; className?: string }) {
  return (
    <Select value={account.config.defaultAccountId ?? ""} onValueChange={(id) => void account.choose(id)} disabled={account.busy}>
      <SelectTrigger className={`${BEM}__select ${className}`} aria-label="Account"><SelectValue placeholder="Choose an account" /></SelectTrigger>
      <SelectContent>{account.accounts.map((one) => <SelectItem key={one.id} value={one.id}>{one.name}</SelectItem>)}</SelectContent>
    </Select>
  );
}

/** For a connection that may not list its accounts. */
function AccountId({ account }: { account: Account }) {
  const [id, setId] = useState("");
  const use = () => { if (id.trim() && !account.busy) void account.choose(id.trim()).then(() => setId("")); };
  return (
    <div className={`${BEM}__id space-y-1.5`}>
      <div className="flex items-center gap-2">
        <Input aria-label="Account ID" value={id} onChange={(e) => setId(e.target.value)} placeholder="Account ID" onKeyDown={(e) => { if (e.key === "Enter") use(); }} />
        <Button variant="outline" className="shrink-0" onClick={use} disabled={account.busy || !id.trim()}>Use account</Button>
      </div>
      <p className="opacity-70">This connection cannot list its accounts. The ID stands in the address of your Cloudflare dashboard, after dash.cloudflare.com/.</p>
    </div>
  );
}

function Areas({ account }: { account: Account }) {
  return (
    <ul className={`${BEM}__areas grid grid-cols-2 gap-x-6`}>
      {account.areas.map(({ area, label, state }) => (
        <li key={area} className={`${BEM}__area ${BEM}__area--${state} flex min-w-0 items-center gap-2 py-1`}>
          {state === "enabled" ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : state === "disabled" ? <Lock className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden /> : <CircleHelp className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />}
          <span className={`min-w-0 flex-1 truncate ${state === "enabled" ? "" : "opacity-70"}`}>{label}</span>
          {state !== "enabled" && <span className="shrink-0 opacity-70">{state === "disabled" ? "No permission" : "Not known"}</span>}
        </li>
      ))}
    </ul>
  );
}

export function AccountPanel({ account }: { account: Account }) {
  const { status, busy, config, accounts, areas } = account;
  const token = config.authMode === "api_token";
  const missing = areas.filter((one) => one.state === "disabled").map((one) => one.label);
  const lost = status === "auth_expired" || status === "disconnected";
  const checkedAt = config.capabilitiesScannedAt && new Date(config.capabilitiesScannedAt).toLocaleString();
  return (
    <div className={`${BEM} flex flex-col gap-4`}>
      <div className={`${BEM}__head flex items-center gap-2`}>
        <Cloud className="h-4 w-4 shrink-0" aria-hidden />
        {accounts.length > 1 ? <AccountSelect account={account} className="min-w-0 flex-1" /> : <span className={`${BEM}__name min-w-0 flex-1 truncate font-medium`} title={account.name ?? undefined}>{account.name ?? "No account chosen"}</span>}
        <span className={`${BEM}__status shrink-0 opacity-70`}>{STATUS[status]}</span>
      </div>
      {status !== "loading" && accounts.length === 0 && !lost && <AccountId account={account} />}

      {account.expiresSoon && <Note icon={<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />} action={<Button variant="outline" size="sm" className="shrink-0" onClick={() => void account.connect("api_token")} disabled={busy}>Replace the token</Button>}>This API token expires within 14 days.</Note>}
      {lost ? (
        <Note icon={<Lock className="h-4 w-4 shrink-0" aria-hidden />} action={<Button size="sm" className="shrink-0" onClick={() => void account.connect(token ? "api_token" : "oauth")} disabled={busy}>{token ? "Enter a new token" : "Sign in again"}</Button>}>Cloudflare no longer accepts this connection.</Note>
      ) : missing.length > 0 && (
        <Note icon={<Lock className="h-4 w-4 shrink-0" aria-hidden />} action={token
          ? <Button size="sm" className="shrink-0" onClick={() => void account.checkAgain()} disabled={busy}>Check again</Button>
          : <Button size="sm" className="shrink-0" onClick={() => void account.connect("oauth")} disabled={busy}>Sign in again</Button>}>
          <span className="font-medium">{missing.length === 1 ? "1 area needs permission" : `${missing.length} areas need permission`}:</span> {missing.join(", ")}.{token && ` Add ${missing.length === 1 ? "it" : "them"} to the API token at Cloudflare first.`}
        </Note>
      )}

      {!lost && (
        <section className={`${BEM}__can`}>
          <div className="mb-1 flex items-center gap-2">
            <h3 className="flex-1 font-medium">What this connection can open</h3>
            {/* With a token the note above has this button. */}
            {!(token && missing.length > 0) && <Button variant="ghost" size="sm" onClick={() => void account.checkAgain()} disabled={busy || status === "loading"} title={checkedAt ? `Checked ${checkedAt}` : "Not checked yet"}>
              <RefreshCw className={`mr-1 h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden /> Check again
            </Button>}
          </div>
          {status === "loading" && !config.capabilities ? <CfLinesSkeleton label="Reading what this connection can open" /> : <Areas account={account} />}
        </section>
      )}
      {account.error && <p role="alert" className={`${BEM}__error break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive`}>{account.error}</p>}
    </div>
  );
}

function Note({ icon, action, children }: { icon: ReactNode; action: ReactNode; children: ReactNode }) {
  return <div className={`${BEM}__note flex items-center gap-3 rounded-md bg-muted px-3 py-2`}>{icon}<p className="min-w-0 flex-1">{children}</p>{action}</div>;
}

export function AccountActions({ account }: { account: Account }) {
  const token = account.config.authMode === "api_token";
  return (
    <>
      <Button variant="ghost" onClick={() => void account.connect(token ? "oauth" : "api_token")} disabled={account.busy}>{token ? "Sign in with Cloudflare instead" : "Use an API token instead"}</Button>
      <Button variant="ghost" onClick={() => void account.disconnect()} disabled={account.busy}>Disconnect</Button>
    </>
  );
}

export function AccountModal({ account, onClose }: { account: Account; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} size="md" className={`${BEM}-modal`}>
      <Modal.Header>Manage account</Modal.Header>
      <Modal.Body className="max-h-[70vh] overflow-y-auto"><AccountPanel account={account} /></Modal.Body>
      <Modal.Footer><AccountActions account={account} /></Modal.Footer>
    </Modal>
  );
}
