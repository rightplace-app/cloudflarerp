// A tunnel's ingress as the editor holds it, and what saving sends back.

export interface IngressRule {
  hostname?: string;
  service?: string;
  path?: string;
  [k: string]: unknown;
}

export interface TunnelConfig {
  ingress?: IngressRule[];
  [k: string]: unknown;
}

const text = (value?: string) => (value ?? "").trim();

/** The catch-all is the last rule when it names no hostname and no path. */
export function splitIngress(config: TunnelConfig): { rules: IngressRule[]; catchAll: IngressRule | null } {
  const ingress = config.ingress ?? [];
  const last = ingress[ingress.length - 1];
  return last && !text(last.hostname) && !text(last.path) ? { rules: ingress.slice(0, -1), catchAll: last } : { rules: ingress, catchAll: null };
}

/** Everything the loaded config had stays; only the rules and the catch-all service are replaced.
 *  A half-filled rule is refused, so that saving never drops one without saying so. */
export function configToSave(loaded: TunnelConfig, rows: IngressRule[], catchAllService: string): TunnelConfig {
  const rules = rows.filter((r) => text(r.hostname) || text(r.path) || text(r.service));
  if (rules.some((r) => !text(r.service) || !(text(r.hostname) || text(r.path)))) {
    throw new Error("Each rule needs a service and a hostname or a path. Complete it or remove it.");
  }
  const catchAll = splitIngress(loaded).catchAll;
  return { ...loaded, ingress: [...rules, { ...catchAll, service: text(catchAllService) || "http_status:404" }] };
}
