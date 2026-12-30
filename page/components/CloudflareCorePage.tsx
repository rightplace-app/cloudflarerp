// Owner page of the Cloudflare applet: the dashboard of the account with "Manage account" over it, and in the
// settings (`Account`) the same account in place. The areas (DNS, Storage, Workers, Tunnels, Zero Trust) are modules
// of this applet (`parentApplet` in their applet.json); `CloudflareFrame` lists them in the left sidebar and shows
// the connect view while no connection is assigned.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { AccountActions, AccountModal, AccountPanel } from "../account/AccountPanel.js";
import { useAccount } from "../account/useAccount.js";
import { OverviewDashboard } from "../overview/OverviewDashboard.js";
import { useAccountWindow } from "../shared/cloudflare/components/accountWindow.js";
import { CfOverviewSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";

const BEM = "comp-cloudflare-core";

export default function CloudflareCorePage({ ctx, settings }: { ctx: AppletCtx; settings?: boolean }) {
  const account = useAccount(ctx);
  const window = useAccountWindow();
  const { status, config } = account;

  // Without an account nothing can be shown of it: the account in place asks for one.
  if (!settings && config.defaultAccountId && (status === "connected" || status === "loading")) {
    return (
      <div className={`${BEM} flex h-full flex-col overflow-hidden`}>
        {account.error && !window?.open && <p role="alert" className={`${BEM}__error shrink-0 border-b border-border px-3 py-2 text-destructive`}>{account.error}</p>}
        <div className="min-h-0 flex-1"><OverviewDashboard key={config.defaultAccountId} ctx={ctx} account={account} onManage={() => window?.setOpen(true)} /></div>
        {window?.open && <AccountModal account={account} onClose={() => window.setOpen(false)} />}
      </div>
    );
  }
  if (!settings && status === "loading") return <CfOverviewSkeleton />;
  return (
    <div className={`${BEM} ${BEM}--account h-full overflow-auto p-4`}>
      <div className="flex max-w-xl flex-col gap-4">
        <AccountPanel account={account} />
        <div className={`${BEM}__actions flex gap-2 border-t border-border pt-3`}><AccountActions account={account} /></div>
      </div>
    </div>
  );
}
