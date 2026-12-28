// Calls a method of the Cloudflare Applets for a page.

/** Files of a drop on the page that the method may claim. */
export interface CallOptions { fileSources?: Array<{ kind: "native-drop"; receiptId: string }> }
type MethodsBag = Record<string, (params: unknown, options?: CallOptions) => Promise<unknown>>;

/** RightPlace runs few Applets at once and refuses a call when all places are taken. Such a call never began,
 *  so it is made again, whatever it does. */
const BUSY = /portable runner is busy/;
const WAITS_MS = [300, 600, 1000, 1500, 2000, 3000, 4000];

const textOf = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e) ?? "");

export async function callMethod<T>(ctx: unknown, name: string, params: Record<string, unknown>, waits: readonly number[] = WAITS_MS, options?: CallOptions): Promise<T> {
  const { methods } = ctx as { methods: MethodsBag };
  for (let tries = 0; ; tries++) {
    try {
      return (await (options ? methods[name](params, options) : methods[name](params))) as T;
    } catch (e) {
      if (!BUSY.test(textOf(e))) throw e;
      if (tries >= waits.length) throw new Error("RightPlace is busy with other Applets. Try again in a moment.");
      await new Promise((done) => setTimeout(done, waits[tries]));
    }
  }
}
