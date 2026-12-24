//! `@rightplace/cloudflare-storage` methods in Rust (profile
//! `portable-wasm-v1`, desktop-design.md §21): R2 buckets, D1 databases
//! (and `queryD1`), KV namespaces, keys and values, Hyperdrive configs.
//!
//! A port of `../src/methods/index.ts` over the Cloudflare helper of
//! `shared/cloudflare/lib/api.ts` (see `cf.rs`). Host access is
//! `http.requestAuthed`, `core.invoke` of `cmd_get_resource` (the account id of the resource
//! config) and `eventEmit`, with the params the Node sidecar sent through
//! `host-ctx.ts`.

mod cf;
mod objects;

use cf::{acct_path, cf_api, cf_api_all, enc, js_string, log_activity, opt_str, str_param, truthy, Req, R};
use objects::{delete_objects, list_bucket_addresses, put_object};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-storage";

rp_applet_guest::methods! {
    health => health,
    listBuckets => list_buckets,
    createBucket => create_bucket,
    deleteBucket => delete_bucket,
    putObject => put_object,
    deleteObjects => delete_objects,
    listBucketAddresses => list_bucket_addresses,
    listD1Databases => list_d1_databases,
    createD1Database => create_d1_database,
    deleteD1Database => delete_d1_database,
    queryD1 => query_d1,
    listKvNamespaces => list_kv_namespaces,
    createKvNamespace => create_kv_namespace,
    deleteKvNamespace => delete_kv_namespace,
    listKvKeys => list_kv_keys,
    getKvValue => get_kv_value,
    putKvValue => put_kv_value,
    deleteKvKey => delete_kv_key,
    listHyperdriveConfigs => list_hyperdrive_configs,
    createHyperdriveConfig => create_hyperdrive_config,
    updateHyperdriveConfig => update_hyperdrive_config,
    deleteHyperdriveConfig => delete_hyperdrive_config,
}

fn health(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

// ── R2 ───────────────────────────────────────────────────────────────

fn list_buckets(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "r2/buckets")?;
    let result = cf_api(ctx, &resource_id, &Req::get(path))?;
    // `result?.buckets ?? []`.
    Ok(match result.get("buckets") {
        Some(buckets) if !buckets.is_null() => buckets.clone(),
        _ => json!([]),
    })
}

fn create_bucket(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(ctx, &resource_id, "r2/buckets")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(json!({ "name": name })))?;
    log_activity(ctx, &resource_id, &format!("Created R2 bucket {name}"));
    Ok(out)
}

fn delete_bucket(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(ctx, &resource_id, &format!("r2/buckets/{}", enc(&name)))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, &format!("Deleted R2 bucket {name}"));
    Ok(out)
}

// ── D1 ───────────────────────────────────────────────────────────────

fn list_d1_databases(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "d1/database")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

fn create_d1_database(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(ctx, &resource_id, "d1/database")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(json!({ "name": name })))?;
    log_activity(ctx, &resource_id, &format!("Created D1 database {name}"));
    Ok(out)
}

fn delete_d1_database(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let database_id = str_param(&params, "databaseId")?;
    let path = acct_path(ctx, &resource_id, &format!("d1/database/{database_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted D1 database");
    Ok(out)
}

/// Check one entry of D1's `result: [{ results, meta, success }]`.
fn check_d1_statement(index: usize, item: &Value) -> Result<(), MethodError> {
    let n = index + 1;
    let Value::Object(statement) = item else {
        return Err(MethodError::new(format!("D1 statement {n} returned an invalid result")));
    };
    if statement.get("success").is_some_and(|s| !s.is_boolean()) {
        return Err(MethodError::new(format!("D1 statement {n} returned an invalid success flag")));
    }
    if statement.get("success") == Some(&Value::Bool(false)) {
        // `statement.error ?? statement.errors`.
        let detail = statement.get("error").filter(|v| !v.is_null()).or_else(|| statement.get("errors")).filter(|v| !v.is_null());
        let message = match detail {
            Some(Value::String(s)) => s.clone(),
            None => "no error detail returned".to_owned(),
            Some(other) => other.to_string(),
        };
        return Err(MethodError::new(format!("D1 statement {n} failed: {message}")));
    }
    if let Some(results) = statement.get("results").filter(|v| !v.is_null()) {
        let valid = results.as_array().is_some_and(|rows| rows.iter().all(Value::is_object));
        if !valid {
            return Err(MethodError::new(format!("D1 statement {n} returned invalid rows")));
        }
    }
    if let Some(meta) = statement.get("meta").filter(|v| !v.is_null()) {
        let valid = meta.as_object().is_some_and(|m| m.get("changes").is_none_or(Value::is_number));
        if !valid {
            return Err(MethodError::new(format!("D1 statement {n} returned invalid metadata")));
        }
    }
    Ok(())
}

fn query_d1(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let database_id = str_param(&params, "databaseId")?;
    let sql = str_param(&params, "sql")?;
    let sql_params = params.get("params").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!([]));
    let path = acct_path(ctx, &resource_id, &format!("d1/database/{database_id}/query"))?;
    let result = cf_api(
        ctx,
        &resource_id,
        &Req::new("POST", path).body(json!({ "sql": sql, "params": sql_params })),
    )?;
    let statements = match &result {
        Value::Array(items) if !items.is_empty() => items,
        _ => return Err(MethodError::new("D1 query returned no statement results")),
    };
    for (index, item) in statements.iter().enumerate() {
        check_d1_statement(index, item)?;
    }
    let first = &statements[0];
    let rows: Vec<Value> = first.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    let columns: Vec<Value> = rows
        .first()
        .and_then(Value::as_object)
        .map(|row| row.keys().map(|k| Value::String(k.clone())).collect())
        .unwrap_or_default();
    let rows_affected = first.get("meta").and_then(|m| m.get("changes")).cloned().unwrap_or_else(|| json!(0));
    log_activity(ctx, &resource_id, "Ran D1 query");
    Ok(json!({ "columns": columns, "rows": rows, "rowsAffected": rows_affected }))
}

// ── KV ───────────────────────────────────────────────────────────────

fn list_kv_namespaces(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "storage/kv/namespaces")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

fn create_kv_namespace(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let title = str_param(&params, "title")?;
    let path = acct_path(ctx, &resource_id, "storage/kv/namespaces")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(json!({ "title": title })))?;
    log_activity(ctx, &resource_id, &format!("Created KV namespace {title}"));
    Ok(out)
}

fn delete_kv_namespace(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let namespace_id = str_param(&params, "namespaceId")?;
    let path = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted KV namespace");
    Ok(out)
}

fn list_kv_keys(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let namespace_id = str_param(&params, "namespaceId")?;
    let path = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/keys"))?;
    // `query: { limit: 1000, cursor, prefix }`: an undefined entry is dropped.
    let mut req = Req::get(path).query("limit", 1000);
    if let Some(cursor) = opt_str(&params, "cursor") {
        req = req.query("cursor", cursor);
    }
    if let Some(prefix) = opt_str(&params, "prefix") {
        req = req.query("prefix", prefix);
    }
    let keys = cf_api(ctx, &resource_id, &req)?;
    Ok(json!({ "keys": if keys.is_null() { json!([]) } else { keys } }))
}

fn get_kv_value(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let namespace_id = str_param(&params, "namespaceId")?;
    let key = str_param(&params, "key")?;
    let path = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/values/{}", enc(&key)))?;
    let mut req = Req::get(path);
    req.raw_response = true;
    let value = cf_api(ctx, &resource_id, &req)?;
    Ok(json!({ "value": value }))
}

fn put_kv_value(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let namespace_id = str_param(&params, "namespaceId")?;
    let key = str_param(&params, "key")?;
    let value = opt_str(&params, "value").unwrap_or_default();
    let path = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/values/{}", enc(&key)))?;
    let mut req = Req::new("PUT", path);
    req.raw_body = Some(value);
    let out = cf_api(ctx, &resource_id, &req)?;
    log_activity(ctx, &resource_id, &format!("Wrote KV key {key}"));
    Ok(out)
}

fn delete_kv_key(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let namespace_id = str_param(&params, "namespaceId")?;
    let key = str_param(&params, "key")?;
    let path = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/values/{}", enc(&key)))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, &format!("Deleted KV key {key}"));
    Ok(out)
}

// ── Hyperdrive ───────────────────────────────────────────────────────

fn list_hyperdrive_configs(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "hyperdrive/configs")?;
    let result = cf_api(ctx, &resource_id, &Req::get(path))?;
    Ok(if result.is_null() { json!([]) } else { result })
}

/// `{ name, origin, ...(caching ? { caching } : {}) }`.
fn hyperdrive_body(params: &Value) -> Value {
    let mut body = Map::new();
    body.insert("name".into(), params.get("name").cloned().unwrap_or(Value::Null));
    if let Some(origin) = params.get("origin") {
        body.insert("origin".into(), origin.clone());
    }
    if let Some(caching) = params.get("caching").filter(|c| truthy(c)) {
        body.insert("caching".into(), caching.clone());
    }
    Value::Object(body)
}

fn create_hyperdrive_config(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = js_string(params.get("name").unwrap_or(&Value::Null));
    let path = acct_path(ctx, &resource_id, "hyperdrive/configs")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(hyperdrive_body(&params)))?;
    log_activity(ctx, &resource_id, &format!("Created Hyperdrive config {name}"));
    Ok(out)
}

fn update_hyperdrive_config(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let config_id = str_param(&params, "configId")?;
    let name = js_string(params.get("name").unwrap_or(&Value::Null));
    let path = acct_path(ctx, &resource_id, &format!("hyperdrive/configs/{config_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("PUT", path).body(hyperdrive_body(&params)))?;
    log_activity(ctx, &resource_id, &format!("Updated Hyperdrive config {name}"));
    Ok(out)
}

fn delete_hyperdrive_config(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let config_id = str_param(&params, "configId")?;
    let path = acct_path(ctx, &resource_id, &format!("hyperdrive/configs/{config_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted Hyperdrive config");
    Ok(out)
}

