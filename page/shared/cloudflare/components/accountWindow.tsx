// How a Cloudflare page connects: RightPlace's own window over the page (`ctx.sdk.cloudServers.connect`), and whether
// "Manage account" is open, which the frame keeps while its page starts again with the changed connection.

import { createContext, useContext } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

const SETTINGS_ROUTE = "/settings/cloud-servers";

export type ConnectMethod = "oauth" | "api_token";

export interface AccountWindow { open: boolean; setOpen: (open: boolean) => void }
const Context = createContext<AccountWindow | null>(null);
export const AccountWindowProvider = Context.Provider;
/** Null outside the frame: in the Applet's settings, which show the account in place. */
export const useAccountWindow = () => useContext(Context);

/** Settings > Cloud accounts over this page. Throws a sentence to show when it cannot. */
async function openCloudAccounts(ctx: AppletCtx): Promise<{ changed: boolean }> {
  const answer = (await ctx.sdk.navigation?.setActiveRoute(SETTINGS_ROUTE)) as { opened?: boolean } | null | undefined | void;
  if (!answer?.opened) throw new Error("Open Settings > Cloud accounts in RightPlace.");
  return { changed: false };
}

/** Signs in, or asks for a token, for this Applet's own connection. An older RightPlace shows its Settings. */
export const connectAccount = (ctx: AppletCtx, method: ConnectMethod): Promise<{ changed: boolean }> =>
  ctx.sdk.cloudServers?.connect?.(ctx.resourceId ?? "", { method }) ?? openCloudAccounts(ctx);

export const disconnectAccount = (ctx: AppletCtx): Promise<{ changed: boolean }> =>
  ctx.sdk.cloudServers?.disconnect?.(ctx.resourceId ?? "") ?? openCloudAccounts(ctx);
