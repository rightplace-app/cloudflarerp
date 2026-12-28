//! `@rightplace/cloudflare-core` methods in Rust (profile `portable-wasm-v1`,
//! desktop-design.md §21 and §23.1).
//!
//! A port of the Node sidecar methods in `../src/methods/index.ts`,
//! `../src/lib/connection.ts` and `../src/lib/oauth.ts`, over the Cloudflare
//! helper of `shared/cloudflare/lib/api.ts` (`cf.rs`). Host access is listed
//! in `cf.rs`; `ctx.invoke("cmd_*")` goes through `core.invoke`, with the
//! commands declared in `applet.json` `portable.commands`.
//!
//! The Zod schemas of the TypeScript ran around every body: params were
//! parsed (unknown keys dropped, a wrong type is
//! `METHOD_VALIDATION_FAILED: Validation failed for params`) and so were the
//! results (`Validation failed for returns`, keys in schema order).
//!
//! Settings owns authorization. This module consumes its selected connection.

mod approval;
mod uploads;
mod usage;
use dashboards::{delete_dashboard, get_dashboards, list_metrics, save_dashboard};
use usage::get_usage;
use uploads::{discard_uploads, prepare_uploads, upload_lent, upload_prepared, upload_r2_file};
mod cf;
mod dashboards;
mod deletion;
mod filter;
mod js;
mod sql;
#[cfg(test)]
mod approval_tests;

use cf::{cf_api, cfg_get, get_resource_config, mark_status, set_config, Req, Thrown, T};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-core";
const CAPABILITY_AREAS: [&str; 12] =
    ["zones", "dns", "workers", "pages", "queues", "r2", "d1", "kv", "hyperdrive", "tunnels", "access", "account"];
const FOURTEEN_DAYS_MS: f64 = 14.0 * 24.0 * 60.0 * 60.0 * 1000.0;

rp_applet_guest::methods! {
    health => health,
    getResourceContext => get_resource_context,
    initResource => init_resource,
    checkConnection => check_connection,
    listAccounts => list_accounts,
    setAccount => set_account,
    scanCapabilities => scan_capabilities_method,
    getUsage => get_usage,
    listMetrics => list_metrics,
    getDashboards => get_dashboards,
    saveDashboard => save_dashboard,
    deleteDashboard => delete_dashboard,
    getDeletionSetting => get_deletion_setting,
    setDeletionSetting => set_deletion_setting,
    getCapabilities => get_capabilities,
    apiRequest => api_request,
    uploadLent => upload_lent,
    uploadR2File => upload_r2_file,
    prepareUploads => prepare_uploads,
    uploadPrepared => upload_prepared,
    discardUploads => discard_uploads,
    checkApproval => check_approval,
}

type R = Result<Value, MethodError>;

#[cfg(test)]
thread_local! {
    pub(crate) static TEST_NOW: std::cell::Cell<Option<f64>> = const { std::cell::Cell::new(None) };
}

/// `Date.now()`
fn now() -> f64 {
    #[cfg(test)]
    if let Some(t) = TEST_NOW.with(|c| c.get()) {
        return t;
    }
    rp_applet_guest::now_ms().floor()
}

// ---------------------------------------------------------------------------
// Zod

fn params_invalid() -> MethodError {
    MethodError::coded("METHOD_VALIDATION_FAILED", "Validation failed for params")
}

fn returns_invalid() -> MethodError {
    MethodError::coded("METHOD_VALIDATION_FAILED", "Validation failed for returns")
}

enum Kind {
    Str,
    Bool,
    Unknown,
    Enum(&'static [&'static str]),
    /// `z.record(z.union([z.string(), z.number(), z.boolean()]))`
    Query,
}

/// `z.object({...}).parse(params)`: the declared keys, in schema order.
fn parse(params: &Value, fields: &[(&str, Kind, bool)]) -> Result<Map<String, Value>, MethodError> {
    let Value::Object(input) = params else { return Err(params_invalid()) };
    let mut out = Map::new();
    for (key, kind, required) in fields {
        let value = match input.get(*key) {
            None => {
                if *required && !matches!(kind, Kind::Unknown) {
                    return Err(params_invalid());
                }
                continue;
            }
            Some(v) => v,
        };
        let ok = match kind {
            Kind::Str => value.is_string(),
            Kind::Bool => value.is_boolean(),
            Kind::Unknown => true,
            Kind::Enum(options) => value.as_str().is_some_and(|s| options.contains(&s)),
            Kind::Query => value.as_object().is_some_and(|m| m.values().all(|v| v.is_string() || v.is_number() || v.is_boolean())),
        };
        if !ok {
            return Err(params_invalid());
        }
        out.insert((*key).to_owned(), value.clone());
    }
    Ok(out)
}

fn resource_only(params: &Value) -> Result<String, MethodError> {
    let p = parse(params, &[("resourceId", Kind::Str, true)])?;
    Ok(p["resourceId"].as_str().unwrap_or_default().to_owned())
}

fn obj(entries: Vec<(&str, Option<Value>)>) -> Map<String, Value> {
    entries.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_owned(), v))).collect()
}

// ---------------------------------------------------------------------------
// connection.ts

/// `${value}` of an `undefined`-able value.
fn s(value: Option<&Value>) -> String {
    js::string(value)
}

/// `(<expr> ?? []).map((a) => ({ id: a.id, name: a.name, type: a.type }))`
fn slim_accounts(raw: Option<&Value>, expr: &str) -> T<Vec<Value>> {
    let list = match raw {
        None | Some(Value::Null) => return Ok(Vec::new()),
        some => js::array(some, &format!("({expr} ?? [])"), "map")?,
    };
    let mut out = Vec::with_capacity(list.len());
    for a in list {
        out.push(Value::Object(obj(vec![
            ("id", js::prop_strict(Some(a), "id")?.cloned()),
            ("name", js::prop(Some(a), "name").cloned()),
            ("type", js::prop(Some(a), "type").cloned()),
        ])));
    }
    Ok(out)
}

fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

/// The account selection kept after loading `accounts`.
fn default_account(cfg: &Value, accounts: &[Value]) -> T<Value> {
    let prior = cfg_get(cfg, "defaultAccountId")?;
    let prior_valid =
        js::truthy(prior) && (accounts.is_empty() || accounts.iter().any(|a| same(js::prop(Some(a), "id"), prior)));
    Ok(if prior_valid {
        prior.cloned().unwrap_or(Value::Null)
    } else {
        js::or(accounts.first().and_then(|a| js::prop(Some(a), "id")), json!(""))
    })
}

/// `e instanceof Error ? e.message : String(e)`
fn error_message(e: &Thrown) -> Value {
    json!(e.message)
}

/// `buildCapabilityProbes`
fn capability_probes(cfg: &Value) -> T<Vec<(&'static str, String)>> {
    let acc = js::or(cfg_get(cfg, "defaultAccountId")?, json!(""));
    let mut probes = vec![("zones", "zones".to_owned()), ("account", "accounts".to_owned())];
    if !js::truthy(Some(&acc)) {
        return Ok(probes);
    }
    let a = |suffix: &str| format!("accounts/{}/{suffix}", s(Some(&acc)));
    probes.extend([
        ("workers", a("workers/scripts")),
        ("pages", a("pages/projects")),
        ("queues", a("queues")),
        ("r2", a("r2/buckets")),
        ("d1", a("d1/database")),
        ("kv", a("storage/kv/namespaces")),
        ("hyperdrive", a("hyperdrive/configs")),
        ("tunnels", a("cfd_tunnel")),
        ("access", a("access/apps")),
    ]);
    Ok(probes)
}

fn probe_state(result: T<Option<Value>>) -> &'static str {
    match result {
        Ok(_) => "enabled",
        Err(e) if e.is_auth_failure() => "disabled",
        Err(_) => "unknown",
    }
}

/// `scanCapabilities`
fn scan_capabilities(ctx: &Ctx, resource_id: &str) -> T<(Map<String, Value>, String)> {
    let server = assignment(ctx, resource_id)?;
    if server.is_null() { return Err(Thrown::error("Choose a connection in Cloud Servers.")); }
    let probes = capability_probes(&json!({"defaultAccountId":server["selectedAccountId"]}))?;
    let mut caps = Map::new();
    for (area, path) in probes {
        let state = probe_state(cf_api(ctx, resource_id, &Req::get(path).per_page(1)));
        caps.insert(area.to_owned(), json!(state));
    }
    if caps.get("zones") == Some(&json!("enabled")) {
        let dns = (|| -> T<&'static str> {
            let zones = cf_api(ctx, resource_id, &Req::get("zones").per_page(1))?;
            // `zones.length > 0`
            let first = match &zones {
                None => return Err(js::type_error("Cannot read properties of undefined (reading 'length')").into()),
                Some(Value::Null) => return Err(js::type_error("Cannot read properties of null (reading 'length')").into()),
                Some(Value::Array(items)) if !items.is_empty() => Some(&items[0]),
                Some(Value::String(text)) if !text.is_empty() => None,
                _ => return Ok("enabled"),
            };
            let attempt = (|| -> T<Option<Value>> {
                let id = match first {
                    Some(Value::Null) => return Err(js::type_error("Cannot read properties of null (reading 'id')").into()),
                    Some(zone) => js::prop(Some(zone), "id").cloned(),
                    None => None,
                };
                cf_api(ctx, resource_id, &Req::get(format!("zones/{}/dns_records", s(id.as_ref()))).per_page(1))
            })();
            Ok(probe_state(attempt))
        })()
        .unwrap_or("unknown");
        caps.insert("dns".into(), json!(dns));
    } else {
        let zones = caps.get("zones").cloned().unwrap_or(json!("unknown"));
        caps.insert("dns".into(), zones);
    }
    for area in CAPABILITY_AREAS {
        if !js::truthy(caps.get(area)) {
            caps.insert(area.to_owned(), json!("unknown"));
        }
    }
    let scanned_at = js::iso_string(now()).unwrap_or_default();
    let _ = set_config(
        ctx,
        resource_id,
        json!({ "capabilities": Value::Object(caps.clone()), "capabilitiesScannedAt": scanned_at }),
    );
    Ok((caps, scanned_at))
}

fn assignment(ctx: &Ctx, resource_id: &str) -> T {
    cf::op(ctx, "cloudServers.connection", json!({ "resourceId": resource_id }))
}

fn initialize_assignment(ctx: &Ctx, rid: &str, cfg: &Value, server: &Value) -> T {
    let resource_id = rid;
    let mut accounts: Vec<Value> = Vec::new();
    let mut accounts_error = Value::Null;
    match cf_api(ctx, resource_id, &Req::get("accounts").per_page(50)).and_then(|raw| slim_accounts(raw.as_ref(), "raw")) {
        Ok(list) => {
            accounts = list;
            if accounts.is_empty() {
                accounts_error = json!("This token returned no accounts. Enter your Account ID manually.");
            }
        }
        Err(e) => accounts_error = error_message(&e),
    }

    let prior_account = if server["accountId"].is_string() {
        server["accountId"].clone()
    } else if cfg["cloudServerId"].is_null() && (cfg["credentialKey"].is_null() || server["id"] == format!("cloudflare-{rid}")) {
        cfg["defaultAccountId"].clone()
    } else { Value::Null };
    let default_account_id = default_account(&json!({"defaultAccountId":prior_account}), &accounts)?;
    set_config(
        ctx,
        resource_id,
        json!({
            "cloudServerId":server["id"], "cloudServerRevision":server["revision"],
            "authMode":server["authMode"], "accounts":accounts, "accountsError":accounts_error,
            "defaultAccountId":default_account_id, "credentialKey":null, "capabilities":null,
            "capabilitiesScannedAt":null, "tokenId":null, "tokenExpiresOn":null,
        }),
    )?;
    let capabilities = scan_capabilities(ctx, resource_id).map(|(caps, _)| caps).unwrap_or_default();
    Ok(json!({"accounts":accounts, "capabilities":capabilities}))
}

fn health(_ctx: &Ctx, params: Value) -> R {
    parse(&params, &[])?;
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

fn init_resource(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true), ("folderPath", Kind::Str, false)])?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    check_connection(ctx, json!({"resourceId":resource_id}))
}

/// `!!expiresOn && new Date(expiresOn).getTime() - Date.now() < 14 days`
fn expires_soon(expires_on: &Value) -> bool {
    if !js::truthy(Some(expires_on)) {
        return false;
    }
    let time = match expires_on {
        Value::String(text) => js::parse_date(text),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        _ => f64::NAN,
    };
    time - now() < FOURTEEN_DAYS_MS
}

fn check_connection(ctx: &Ctx, params: Value) -> R {
    let resource_id = resource_only(&params)?;
    let rid = resource_id.as_str();
    let attempt = || -> T<(Value, bool)> {
        let server = assignment(ctx, rid)?;
        if server.is_null() { return Err(Thrown::error("Cloudflare connection not found in Cloud Servers.")); }
        let cfg = get_resource_config(ctx, rid)?;
        let (expires_on, soon) = if server["authMode"] == "oauth" {
            cf_api(ctx, rid, &Req::get("accounts").per_page(1))?;
            (Value::Null, false)
        } else {
            let verify = cf_api(ctx, rid, &Req::get("user/tokens/verify"))?;
            if js::prop_strict(verify.as_ref(), "status")? != Some(&json!("active")) {
                return Err(Thrown::error("Cloudflare API token is inactive."));
            }
            let expires_on = js::or(js::prop_strict(verify.as_ref(), "expires_on")?, Value::Null);
            let soon = expires_soon(&expires_on);
            (expires_on, soon)
        };
        if cfg["cloudServerId"] != server["id"] || cfg["cloudServerRevision"] != server["revision"] {
            initialize_assignment(ctx, rid, &cfg, &server)?;
        }
        let _ = mark_status(ctx, obj(vec![("resourceId", Some(json!(rid))), ("status", Some(json!("connected")))]));
        Ok((expires_on, soon))
    };
    let out = match attempt() {
        Ok((expires_on, soon)) => {
            json!({ "resourceId": rid, "status": "connected", "tokenExpiresOn": expires_on, "expiresSoon": soon, "error": null })
        }
        Err(e) => {
            let msg = e.message.clone();
            let status401 = e.is_auth_failure() || msg.contains("OAUTH_REAUTH_REQUIRED");
            let no_cred = msg.contains("credentialKey")
                || msg.contains("credential ")
                || msg.contains("No httpProfile")
                || msg.contains("not found");
            let status = if no_cred {
                "disconnected"
            } else if status401 {
                "auth_expired"
            } else {
                "error"
            };
            let mark = if no_cred {
                "offline"
            } else if status401 {
                "auth_expired"
            } else {
                "error"
            };
            let _ = mark_status(
                ctx,
                obj(vec![
                    ("resourceId", Some(json!(rid))),
                    ("status", Some(json!(mark))),
                    ("error", if no_cred { None } else { Some(json!(msg)) }),
                ]),
            );
            json!({
                "resourceId": rid,
                "status": status,
                "tokenExpiresOn": null,
                "expiresSoon": false,
                "error": if no_cred { Value::Null } else { json!(msg) },
            })
        }
    };
    // returns: tokenExpiresOn is `z.string().nullable().optional()`.
    if !(out["tokenExpiresOn"].is_string() || out["tokenExpiresOn"].is_null()) {
        return Err(returns_invalid());
    }
    Ok(out)
}

fn list_accounts(ctx: &Ctx, params: Value) -> R {
    let resource_id = resource_only(&params)?;
    let accounts = cf_api(ctx, &resource_id, &Req::get("accounts").per_page(50))?;
    let slim = slim_accounts(accounts.as_ref(), "accounts")?;
    let _ = set_config(ctx, &resource_id, json!({ "accounts": slim }));
    // returns: z.array(z.object({ id: z.string(), name: z.string(), type: z.string().optional() }))
    for a in &slim {
        let ok = a.get("id").is_some_and(Value::is_string)
            && a.get("name").is_some_and(Value::is_string)
            && a.get("type").map_or(true, Value::is_string);
        if !ok {
            return Err(returns_invalid());
        }
    }
    Ok(Value::Array(slim))
}

fn set_account(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true), ("accountId", Kind::Str, true)])?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let account_id = p["accountId"].as_str().unwrap_or_default();
    if account_id.is_empty() {
        return Err(MethodError::new("cloudflare-core.setAccount: missing accountId"));
    }
    set_config(ctx, resource_id, json!({ "defaultAccountId": account_id }))?;
    Ok(json!({ "defaultAccountId": account_id }))
}

fn scan_capabilities_method(ctx: &Ctx, params: Value) -> R {
    let resource_id = resource_only(&params)?;
    let (capabilities, scanned_at) = scan_capabilities(ctx, &resource_id)?;
    Ok(json!({ "capabilities": capabilities, "scannedAt": scanned_at }))
}

/// `{allowed}`: whether whole buckets and databases may be deleted through this Applet.
fn get_deletion_setting(ctx: &Ctx, params: Value) -> R {
    Ok(json!({ "allowed": deletion::allowed(ctx, &resource_only(&params)?) }))
}

fn set_deletion_setting(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true), ("allowed", Kind::Bool, true)])?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let allowed = p["allowed"] == true;
    deletion::set(ctx, resource_id, allowed)?;
    cf::log_activity(ctx, resource_id, if allowed { "Allowed deleting buckets and databases" } else { "Turned off deleting buckets and databases" });
    Ok(json!({ "allowed": allowed }))
}

fn check_approval(ctx: &Ctx, params: Value) -> R {
    approval::check(ctx, params)
}

const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE"];

const ODD_PATH: &str = "The path contains '..', '#', a backslash or a control character. Cloudflare would get another address than the one written.";

/// Whether the address that is sent is the one that is written: `zones/z1/x/..` and `zones/z1#/x`
/// both arrive as `zones/z1`.
fn plain_path(path: &str) -> bool {
    let odd = path.chars().any(|c| c.is_control() || matches!(c, '#' | '\\'));
    let climbs = path.split(['?']).next().unwrap_or_default().split('/').any(|part| matches!(part.to_ascii_lowercase().replace("%2e", ".").trim(), "." | ".."));
    !odd && !climbs
}

fn api_request(ctx: &Ctx, params: Value) -> R {
    let p = parse(
        &params,
        &[
            ("resourceId", Kind::Str, true),
            ("method", Kind::Enum(METHODS), false),
            ("path", Kind::Str, true),
            ("query", Kind::Query, false),
            ("body", Kind::Unknown, false),
            ("accountScoped", Kind::Bool, false),
        ],
    )?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let raw_path = p["path"].as_str().unwrap_or_default();
    let mut path = raw_path.trim_start_matches('/').to_owned();
    if path.is_empty() {
        return Err(MethodError::new("cloudflare-core.apiRequest: missing path"));
    }
    let lower: String = raw_path.chars().take(8).collect::<String>().to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Err(MethodError::new(
            "cloudflare-core.apiRequest: path must be relative to client/v4/ (e.g. 'zones'), not an absolute URL",
        ));
    }
    if !plain_path(&path) {
        return Err(MethodError::new(format!("cloudflare-core.apiRequest: {ODD_PATH}")));
    }
    if p.get("accountScoped") == Some(&json!(true)) {
        let server = assignment(ctx, resource_id)?;
        let acc = server.get("selectedAccountId");
        if !js::truthy(acc) {
            return Err(MethodError::new(
                "cloudflare-core.apiRequest: accountScoped requires a selected account (run setAccount first)",
            ));
        }
        path = format!("accounts/{}/{path}", s(acc));
    }
    let method = p.get("method").and_then(Value::as_str).unwrap_or("GET").to_owned();
    if method == "DELETE" && deletion::whole_thing(&path) {
        return Err(MethodError::new(format!("cloudflare-core.apiRequest: {}", deletion::BY_ITS_METHOD)));
    }
    let query = match p.get("query") {
        Some(Value::Object(map)) => js::entries(&Value::Object(map.clone()))
            .into_iter()
            .map(|(k, v)| (k, js::string(Some(v))))
            .collect(),
        _ => Vec::new(),
    };
    let req = Req { method: method.clone(), path: path.clone(), query, body: p.get("body").cloned(), at_most: None };
    let result = cf_api(ctx, resource_id, &req)?;
    if let Some(m) = p.get("method").and_then(Value::as_str) {
        if m != "GET" {
            cf::log_activity(ctx, resource_id, &format!("Cloudflare API {m} {path}"));
        }
    }
    Ok(result.unwrap_or(Value::Null))
}

/// The last scan, for the module pages: Core gives this Resource's settings to the main Applet only.
/// Empty when the scan was made with another connection.
fn get_capabilities(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true)])?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let cfg = retained_config(ctx, resource_id, &assignment(ctx, resource_id)?);
    Ok(json!({ "capabilities": if cfg["capabilities"].is_object() { cfg["capabilities"].clone() } else { json!({}) } }))
}

/// The Resource's settings when they were written with the connection it has now, else empty.
fn retained_config(ctx: &Ctx, resource_id: &str, server: &Value) -> Value {
    let cfg = get_resource_config(ctx, resource_id).unwrap_or_else(|_| json!({}));
    let retained = !server.is_null() && ((cfg["cloudServerId"] == server["id"] && cfg["cloudServerRevision"] == server["revision"])
        || (cfg["cloudServerId"].is_null() && server["id"] == format!("cloudflare-{resource_id}") && server["revision"] == 1));
    if retained { cfg } else { json!({}) }
}

fn get_resource_context(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true), ("projectId", Kind::Str, false), ("folderPath", Kind::Str, false)])?;
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let server = assignment(ctx, resource_id)?;
    let cfg = retained_config(ctx, resource_id, &server);
    let mut expiry = None;
    let status_line = (|| -> T<String> {
        if server.is_null() { return Ok("not connected".into()); }
        if server["authMode"] == "oauth" {
            cf_api(ctx, resource_id, &Req::get("accounts").per_page(1))?;
            Ok("connected (OAuth)".into())
        } else {
            let verify = cf_api(ctx, resource_id, &Req::get("user/tokens/verify"))?;
            if verify.as_ref().and_then(|v| v["status"].as_str()) != Some("active") {
                return Ok("not connected".into());
            }
            let expires_on = js::or(js::prop_strict(verify.as_ref(), "expires_on")?, Value::Null);
            let soon = expires_soon(&expires_on);
            expiry = expires_on.as_str().map(str::to_owned);
            Ok(format!("connected{}", if soon { " (token expires soon)" } else { "" }))
        }
    })().unwrap_or_else(|_| "not connected".into());

    // `cfg.accounts?.find((a) => a.id === cfg.defaultAccountId)`
    let default_id = server.get("selectedAccountId").filter(|v| v.is_string());
    let account = match cfg_get(&cfg, "accounts")? {
        None | Some(Value::Null) => None,
        some => {
            let list = js::array(some, "cfg.accounts?", "find")?;
            let mut found = None;
            for a in list {
                if same(js::prop_strict(Some(a), "id")?, default_id) {
                    found = Some(a);
                    break;
                }
            }
            found
        }
    };
    let caps_source = js::or(cfg_get(&cfg, "capabilities")?, json!({}));
    let caps: Vec<String> = match &caps_source {
        Value::String(text) => text.chars().enumerate().map(|(i, c)| format!("  - {i}: {c}")).collect(),
        other => js::entries(other).into_iter().map(|(k, v)| format!("  - {k}: {}", js::string(Some(v)))).collect(),
    };
    let caps = caps.join("\n");
    let account_line = match account {
        Some(a) => format!("- Active account: {} ({})", s(js::prop(Some(a), "name")), s(js::prop(Some(a), "id"))),
        None => default_id.and_then(Value::as_str).map(|id| format!("- Active account: {id}")).unwrap_or_else(|| "- Active account: (none selected)".into()),
    };
    let token_line = expiry.map(|date| format!("- Token expires: {date}"));
    let caps_line = if caps.is_empty() {
        "- Capabilities: not scanned yet".to_owned()
    } else {
        format!(
            "- Capabilities (last scan {}):\n{caps}",
            js::string(Some(&js::or(cfg_get(&cfg, "capabilitiesScannedAt")?, json!("n/a"))))
        )
    };
    let mut lines = vec![
        "# Cloudflare account".to_owned(),
        format!("- Connection: {status_line}"),
        account_line,
        caps_line,
        String::new(),
        "Use the cloudflare-dns / cloudflare-workers / cloudflare-storage / cloudflare-tunnels / cloudflare-security sub-applet tools for area operations, or `@rightplace/cloudflare-core.apiRequest` for anything else on the Cloudflare v4 API.".to_owned(),
    ];
    if let Some(line) = token_line { lines.insert(3, line); }
    Ok(json!({ "markdown": lines.join("\n") }))
}
