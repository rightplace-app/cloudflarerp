// Settings > Deletion: whether whole buckets and databases may be deleted through this Applet.
// Off by default (owner, 2026-12-28); the methods refuse by it, for pages and agents alike.

import { useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Label, Switch } from "@rightplace/ui";
import { CfValueSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import { cfErrorMessage } from "../shared/cloudflare/lib/formatError.js";
import { useAsyncAction, useCfMethods } from "../shared/cloudflare/components/useCfMethods.js";

const CORE = "@rightplace/cloudflare-core";
const BEM = "comp-cloudflare-deletion";

export default function DeletionSettings({ ctx }: { ctx: AppletCtx }) {
  const { call } = useCfMethods(ctx);
  const { busy, error, setError, runAction } = useAsyncAction();
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    const read = () => call<{ allowed: boolean }>(`${CORE}.getDeletionSetting`).then((now) => live && setAllowed(now.allowed), (e) => live && setError(cfErrorMessage(e)));
    void read();
    const stop = ctx.sdk.resourceEvents?.on(() => void read());
    return () => { live = false; stop?.(); };
  }, [call, ctx, setError]);

  const change = (next: boolean) => runAction(async () => {
    setAllowed((await call<{ allowed: boolean }>(`${CORE}.setDeletionSetting`, { allowed: next })).allowed);
  });

  return (
    <div className={`${BEM} flex max-w-2xl flex-col gap-3 p-4`}>
      <div className={`${BEM}__row flex items-start justify-between gap-6`}>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cloudflare-allow-deletion">Allow deleting buckets and databases</Label>
          <p className="opacity-70">R2 buckets, D1 databases, KV namespaces and Hyperdrive configs. The name has to be typed each time. Applies to agents too, who also wait for your yes.</p>
        </div>
        {allowed === null && !error
          ? <CfValueSkeleton />
          : <Switch id="cloudflare-allow-deletion" className={`${BEM}__switch shrink-0`} checked={allowed === true} disabled={busy || allowed === null} onCheckedChange={change} />}
      </div>
      {error && <p role="alert" className={`${BEM}__error text-destructive`}>{error}</p>}
    </div>
  );
}
