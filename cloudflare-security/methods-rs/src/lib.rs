//! `@rightplace/cloudflare-security` methods in Rust (profile
//! `portable-wasm-v1`, desktop-design.md §21): Zero Trust Access apps,
//! per-app policies and service tokens.
//!
//! A port of `../src/methods/index.ts` over the Cloudflare helper of
//! `shared/cloudflare/lib/api.ts` (see `cf.rs`). Host access is
//! `http.requestAuthed`, `core.invoke` of `cmd_get_resource` (the account id of the resource
//! config) and `eventEmit`, with the params the Node sidecar sent through
//! `host-ctx.ts`.

mod cf;

use cf::{acct_path, cf_api, cf_api_all, js_string, log_activity, str_param, truthy, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-security";

rp_applet_guest::methods! {
    health => health,
    listAccessApps => list_access_apps,
    getAccessApp => get_access_app,
    createAccessApp => create_access_app,
    updateAccessApp => update_access_app,
    deleteAccessApp => delete_access_app,
    listAccessPolicies => list_access_policies,
    createAccessPolicy => create_access_policy,
    updateAccessPolicy => update_access_policy,
    deleteAccessPolicy => delete_access_policy,
    listServiceTokens => list_service_tokens,
}

fn health(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

/// An object-valued param (`z.record(z.unknown())`); absent reads as null.
fn field(params: &Value, key: &str) -> Value {
    params.get(key).cloned().unwrap_or(Value::Null)
}

/// `value?.<key>` of a JSON value.
fn prop<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn list_access_apps(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "access/apps")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

fn get_access_app(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}"))?;
    cf_api(ctx, &resource_id, &Req::get(path))
}

fn create_access_app(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app = field(&params, "app");
    if !truthy(prop(&app, "name")) || !truthy(prop(&app, "domain")) {
        return Err(MethodError::new("createAccessApp: app.name and app.domain required"));
    }
    // `{ type: "self_hosted", session_duration: "24h", ...app }`.
    let mut body = Map::new();
    body.insert("type".into(), json!("self_hosted"));
    body.insert("session_duration".into(), json!("24h"));
    if let Some(entries) = app.as_object() {
        for (k, v) in entries {
            body.insert(k.clone(), v.clone());
        }
    }
    let path = acct_path(ctx, &resource_id, "access/apps")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(Value::Object(body)))?;
    log_activity(ctx, &resource_id, &format!("Created Access app {}", js_string(prop(&app, "name"))));
    Ok(out)
}

fn update_access_app(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("PUT", path).body(field(&params, "app")))?;
    log_activity(ctx, &resource_id, "Updated Access app");
    Ok(out)
}

fn delete_access_app(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted Access app");
    Ok(out)
}

fn list_access_policies(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}/policies"))?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

fn create_access_policy(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let policy = field(&params, "policy");
    if !truthy(prop(&policy, "name")) || !truthy(prop(&policy, "decision")) || !truthy(prop(&policy, "include")) {
        return Err(MethodError::new("createAccessPolicy: policy.name, policy.decision, policy.include required"));
    }
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}/policies"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(policy.clone()))?;
    log_activity(ctx, &resource_id, &format!("Created Access policy {}", js_string(prop(&policy, "name"))));
    Ok(out)
}

fn update_access_policy(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let policy_id = str_param(&params, "policyId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}/policies/{policy_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("PUT", path).body(field(&params, "policy")))?;
    log_activity(ctx, &resource_id, "Updated Access policy");
    Ok(out)
}

fn delete_access_policy(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let app_id = str_param(&params, "appId")?;
    let policy_id = str_param(&params, "policyId")?;
    let path = acct_path(ctx, &resource_id, &format!("access/apps/{app_id}/policies/{policy_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted Access policy");
    Ok(out)
}

fn list_service_tokens(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "access/service_tokens")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

#[cfg(test)]
mod parity;
