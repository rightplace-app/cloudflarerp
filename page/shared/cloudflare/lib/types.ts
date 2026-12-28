// shared/cloudflare/lib/types.ts
//
// Shared types for the @rightplace/cloudflare-* applet family.
// Field names mirror the Cloudflare v4 API JSON (snake_case) verbatim —
// do NOT camelCase them; rows go into contentCache and back out to the UI.

export interface CfEnvelope<T = unknown> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  messages: Array<{ code: number; message: string }>;
  result: T;
  result_info?: {
    page: number;
    per_page: number;
    count: number;
    total_count: number;
    total_pages?: number;
  };
}

export interface CfAccount {
  id: string;
  name: string;
  type?: string;
}

export interface CfTokenVerify {
  id: string;
  status: string; // "active" | "disabled" | "expired"
  not_before?: string;
  expires_on?: string;
}

export interface CfZone {
  id: string;
  name: string;
  status: string;
  paused: boolean;
  type: string;
  development_mode: number; // seconds remaining, 0 = off
  name_servers?: string[];
  account?: { id: string; name: string };
}

export interface CfDnsRecord {
  id: string;
  zone_id: string;
  type: string; // A | AAAA | CNAME | TXT | MX | NS | SRV | CAA | ...
  name: string;
  content: string;
  proxiable: boolean;
  proxied: boolean;
  ttl: number; // 1 = automatic
  priority?: number;
  data?: Record<string, unknown>; // SRV and CAA: what the content is made from
  comment?: string | null;
  modified_on?: string;
}

export interface CfWorkerScript {
  id: string; // script name
  created_on?: string;
  modified_on?: string;
  usage_model?: string;
  handlers?: string[];
  last_deployed_from?: string;
  observability?: { enabled?: boolean; logs?: { enabled?: boolean } } | null;
}

/** `listWorkerAddresses`. */
export interface CfWorkerAddress { script: string; address: string; kind: "domain" | "route" }

/** `listWorkerFacts`. */
export interface CfWorkerFacts {
  script: string;
  address?: string;
  bindings: Array<{ type: string; name: string; target: string | null }>;
  schedules: string[];
  error?: string;
}

export interface CfPagesProject {
  id: string;
  name: string;
  subdomain: string;
  domains: string[];
  created_on: string;
  production_branch?: string;
  framework?: string;
  latest_deployment?: CfPagesDeployment | null;
}

export interface CfPagesDeployment {
  id: string;
  created_on?: string;
  url?: string;
  environment?: string;
  latest_stage?: { name?: string; status?: string };
  deployment_trigger?: { type?: string; metadata?: { branch?: string; commit_hash?: string; commit_message?: string } };
}

export interface CfQueue {
  queue_id: string;
  queue_name: string;
  created_on?: string;
  producers_total_count?: number;
  consumers_total_count?: number;
}

export interface CfR2Bucket {
  name: string;
  creation_date: string;
  location?: string;
  storage_class?: string;
}

/** `listBucketFacts`. */
export interface CfBucketFacts {
  bucket: string;
  bytes: number;
  files: number;
  addresses: Array<{ url: string; kind: "domain" | "trial"; ready: boolean }>;
  deletes: Array<{ prefix: string; days?: number; date?: string }>;
  error?: string;
}

export interface CfD1Database {
  uuid: string;
  name: string;
  version?: string;
  created_at?: string;
  file_size?: number;
  num_tables?: number;
}

export interface CfKvNamespace {
  id: string;
  title: string;
  supports_url_encoding?: boolean;
}

export interface CfKvKey {
  name: string;
  expiration?: number;
  metadata?: unknown;
}

export interface CfHyperdriveConfig {
  id: string;
  name: string;
  origin: Record<string, unknown>;
  caching?: Record<string, unknown>;
}

export interface CfTunnel {
  id: string;
  name: string;
  status?: string; // "healthy" | "degraded" | "down" | "inactive"
  created_at?: string;
  conns_active_at?: string | null;
  connections?: CfTunnelConnection[];
}

export interface CfTunnelConnection {
  id?: string;
  colo_name?: string;
  is_pending_reconnect?: boolean;
  origin_ip?: string;
  opened_at?: string;
  conns?: CfTunnelConnection[];
}

export interface CfAccessApp {
  id: string;
  uid: string;
  name: string;
  domain: string;
  type?: string;
  session_duration?: string;
  created_at?: string;
  updated_at?: string;
  /** The policies come with the list. */
  policies?: unknown[];
}

export interface CfAccessPolicy {
  id: string;
  uid: string;
  name: string;
  decision: string; // "allow" | "deny" | "non_identity" | "bypass"
  include: unknown[];
  exclude?: unknown[];
  require?: unknown[];
  precedence?: number;
}

export interface CfServiceToken {
  id: string;
  name: string;
  client_id: string;
  created_at?: string;
  expires_at?: string;
  last_seen_at?: string;
}

/** Capability areas probed by cloudflare-core.scanCapabilities. */
export const CF_CAPABILITY_AREAS = [
  "zones",
  "dns",
  "workers",
  "pages",
  "queues",
  "r2",
  "d1",
  "kv",
  "hyperdrive",
  "tunnels",
  "access",
  "account",
] as const;
export type CfCapabilityArea = (typeof CF_CAPABILITY_AREAS)[number];
export type CfCapabilityState = "enabled" | "disabled" | "unknown";
export type CfCapabilityMap = Partial<Record<CfCapabilityArea, CfCapabilityState>>;

/** Resource configJson shape for the `cloudflare` resource type. */
export interface CloudflareResourceConfig {
  credentialKey?: string | null;
  /** OAuth is the default. `api_token` remains only for existing resources. */
  authMode?: "oauth" | "api_token";
  /** Safe OAuth metadata; credentials remain in host-encrypted cred.db. */
  oauthExpiresAt?: string | null;
  oauthGrantedScope?: string | null;
  accounts?: CfAccount[];
  defaultAccountId?: string;
  /**
   * Why `accounts` came back empty, if it did. A scoped API token that
   * lacks account-enumeration permission (e.g. a D1-only token) can't
   * list `GET /accounts`, so the applet can't auto-pick an account. We
   * persist the reason instead of swallowing it so the UI can prompt for
   * a manual Account ID. `null` once accounts loaded successfully.
   */
  accountsError?: string | null;
  tokenId?: string;
  tokenExpiresOn?: string | null;
  capabilities?: CfCapabilityMap;
  capabilitiesScannedAt?: string;
}
