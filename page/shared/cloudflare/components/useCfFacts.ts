// What a list leaves out and Cloudflare answers item by item (a bucket's size, a Worker's schedule):
// read a few items at a time, each shown when it is there.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cfErrorMessage } from "../lib/formatError.js";

/** As many as one call takes, and as many calls at once. */
const PER_CALL = 5;
const AT_ONCE = 3;

/** undefined: not read yet. `error`: could not be read. */
export type CfFact<F> = (F & { error?: string }) | { error: string } | undefined;

export interface CfFactsOf<F> {
  of: (name: string) => CfFact<F>;
  /** Reads all again; what is shown stays until the new answer is there. */
  again: () => void;
}

/** `read` answers for the names it is given; `nameOf` says which item an answer is about. Both must keep their identity. */
export function useCfFacts<F extends { error?: string }>(names: string[], read: (names: string[]) => Promise<F[]>, nameOf: (fact: F) => string): CfFactsOf<F> {
  const [facts, setFacts] = useState<ReadonlyMap<string, CfFact<F>>>(new Map());
  const [round, setRound] = useState(0);
  const asked = useRef(new Set<string>());
  const latest = useRef(round);
  latest.current = round;
  const wanted = JSON.stringify(names);

  useEffect(() => {
    let live = true;
    const queue = (JSON.parse(wanted) as string[]).filter((name) => !asked.current.has(name));
    const work = async () => {
      while (live && queue.length > 0) {
        const some = queue.splice(0, PER_CALL);
        some.forEach((name) => asked.current.add(name));
        const found = new Map<string, CfFact<F>>();
        try {
          for (const fact of await read(some)) found.set(nameOf(fact), fact);
          for (const name of some) if (!found.has(name)) found.set(name, { error: "Cloudflare did not answer for it" });
        } catch (e) {
          some.forEach((name) => found.set(name, { error: cfErrorMessage(e) }));
        }
        // The list may have changed meanwhile (what it still names is not asked twice); a newer round answers for itself.
        if (latest.current === round) setFacts((now) => new Map([...now, ...found]));
      }
    };
    for (let i = 0; i < AT_ONCE; i++) void work();
    return () => { live = false; };
  }, [wanted, round, read, nameOf]);

  const again = useCallback(() => {
    asked.current = new Set();
    setRound((n) => n + 1);
  }, []);
  return useMemo(() => ({ of: (name: string) => facts.get(name), again }), [facts, again]);
}
