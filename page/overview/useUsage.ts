// What the account did, read section by section: each part of the dashboard shows as soon as it is there.

import { useCallback, useEffect, useRef, useState } from "react";
import type { CfMethods } from "../shared/cloudflare/components/useCfMethods.js";
import type { Filter } from "../shared/cloudflare/lib/dashboards.js";
import { cfErrorMessage } from "../shared/cloudflare/lib/formatError.js";

export interface Usage {
  websites: {
    websites: number; requests: number; failed: number;
    /** A day. */
    visits: number;
    /** Cloudflare keeps a month: nothing to compare 30 days with. */
    before: { requests: number; visits: number; bytes: number } | null;
    bytes: number;
    days: Array<{ date: string; requests: number; visits: number; bytes: number; sites: Record<string, number> }>;
    sites: Array<{ name: string; requests: number; visits: number; bytes: number; failed: number; mostly: number | null }>;
  };
  audience: Record<"paths" | "hosts" | "countries" | "codes" | "devices" | "browsers", Array<{ name: string; requests: number; visits: number }>> & {
    requests: number; cached: number;
    days: Array<{ date: string; fine: number; moved: number; refused: number; failed: number }>;
  };
  workers: {
    requests: number; errors: number; before: { requests: number; errors: number };
    days: Array<{ date: string; requests: number; errors: number }>;
    workers: Array<{ name: string; requests: number; errors: number; cpuMs: number }>;
  };
  /** With the permission for R2 alone only `bytes` is there. */
  r2: { bytes: number; count?: number; buckets?: Array<{ name: string; bytes: number; files: number }>; before?: { bytes: number } };
  d1: { days: Array<{ date: string; rowsRead: number; rowsWritten: number }> };
  durableObjects: { days: Array<{ date: string; requests: number; errors: number }> };
}
export type Section = keyof Usage;

/** undefined: not read yet. `missing`: the connection may not read statistics. */
export type Part = { data?: Usage[Section]; missing?: true; error?: string } | undefined;

/** One question: widgets that ask the same share its answer. */
export interface Question { section: Section; filter: Filter }
export const keyOf = ({ section, filter }: Question): string => `${section} ${JSON.stringify(filter)}`;

const method = "@rightplace/cloudflare-core.getUsage";

/** `questions` are the ones of the dashboard; one that comes later is read then. */
export function useUsage(call: CfMethods["call"], days: number, questions: Question[]) {
  const [parts, setParts] = useState<Record<string, Part>>({});
  const [readAt, setReadAt] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  const [reading, setReading] = useState(0);
  const asked = useRef(new Set<string>());
  const current = useRef("");
  const wanted = JSON.stringify([...new Map(questions.map((one) => [keyOf(one), one])).values()]);
  const key = `${days} ${round}`;

  useEffect(() => {
    // Another period starts empty; a refresh keeps what is shown until the new answer is there.
    if (current.current.split(" ")[0] !== String(days)) setParts({});
    current.current = key;
    for (const question of JSON.parse(wanted) as Question[]) {
      const name = keyOf(question);
      const ask = `${key} ${name}`;
      if (asked.current.has(ask)) continue;
      asked.current.add(ask);
      setReading((n) => n + 1);
      void call<Usage[Section] & { missing?: true }>(method, { section: question.section, days, ...(Object.keys(question.filter).length > 0 && { filter: question.filter }) })
        .then((data) => (data.missing ? { missing: true as const } : { data }), (e) => ({ error: cfErrorMessage(e) }))
        .then((part) => {
          setReading((n) => n - 1);
          if (current.current !== key) return;
          setParts((now) => ({ ...now, [name]: part }));
          setReadAt(Date.now());
        });
    }
  }, [call, days, key, wanted]);

  const refresh = useCallback(() => setRound((n) => n + 1), []);
  return { parts, readAt, reading: reading > 0, refresh };
}
