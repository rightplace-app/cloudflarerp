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

use cf::{acct_path, cf_api, cf_api_all, cf_api_page, enc, js_string, log_activity, opt_str, str_param, truthy, Req, R};
use objects::{delete_objects, discard_uploads, list_bucket_addresses, list_objects, prepare_uploads, put_object, upload_prepared};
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
    listObjects => list_objects,
    prepareUploads => prepare_uploads,
    uploadPrepared => upload_prepared,
    discardUploads => discard_uploads,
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

const BUCKETS: usize = 1000;

fn list_buckets(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "r2/buckets")?;
    // Cloudflare gives 20 when no number is asked for, 1000 at most, ordered by name.
    let mut all: Vec<Value> = Vec::new();
    loop {
        let mut req = Req::get(path.clone()).query("per_page", BUCKETS);
        if let Some(last) = all.last().and_then(|bucket| bucket["name"].as_str()) {
            req = req.query("start_after", last);
        }
        let found = cf_api(ctx, &resource_id, &req)?["buckets"].as_array().cloned().unwrap_or_default();
        let more = found.len() == BUCKETS && found.last() != all.last();
        all.extend(found);
        if !more {
            return Ok(Value::Array(all));
        }
    }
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
    let (keys, info) = cf_api_page(ctx, &resource_id, &req)?;
    let mut out = json!({ "keys": if keys.is_null() { json!([]) } else { keys } });
    if let Some(cursor) = info["cursor"].as_str().filter(|cursor| !cursor.is_empty()) {
        out["cursor"] = json!(cursor);
    }
    Ok(out)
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
    // A plain write drops the key's expiry and metadata: they are read first and written with the new value.
    let list = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/keys"))?;
    // Keys come in order, so the key itself is the first of those that begin with it.
    let there = cf_api(ctx, &resource_id, &Req::get(list).query("limit", 10).query("prefix", &key))?;
    let there = there.as_array().and_then(|keys| keys.iter().find(|one| one["name"] == json!(key))).cloned().unwrap_or(Value::Null);
    let kept: Map<String, Value> = ["expiration", "metadata"].iter().filter(|field| !there[**field].is_null()).map(|field| ((*field).to_owned(), there[*field].clone())).collect();
    if !kept.is_empty() {
        let mut item = kept;
        item.insert("key".into(), json!(key));
        item.insert("value".into(), json!(value));
        let bulk = acct_path(ctx, &resource_id, &format!("storage/kv/namespaces/{namespace_id}/bulk"))?;
        let out = cf_api(ctx, &resource_id, &Req::new("PUT", bulk).body(json!([item])))?;
        if out["unsuccessful_keys"].as_array().is_some_and(|keys| !keys.is_empty()) {
            return Err(MethodError::new(format!("Cloudflare did not write KV key {key}. Try again.")));
        }
        log_activity(ctx, &resource_id, &format!("Wrote KV key {key}"));
        return Ok(Value::Null);
    }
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


#[cfg(test)]
mod list_and_kv_tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    type Sent = Rc<RefCell<Vec<(String, String, Value)>>>;

    /// Answers each request by its method and path; keeps what was sent.
    fn cloudflare(answer: impl Fn(&str, &str) -> Value + 'static) -> (Ctx, Sent) {
        let sent: Sent = Default::default();
        let seen = sent.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    let (method, path) = (p["method"].as_str().unwrap(), p["path"].as_str().unwrap());
                    seen.borrow_mut().push((method.to_owned(), path.to_owned(), p["body"].clone()));
                    json!({ "status": 200, "ok": true, "headers": {}, "body": answer(method, path).to_string() })
                }
                _ => Value::Null,
            })
        });
        (Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) }, sent)
    }

    fn write(there: Value) -> Vec<(String, String, Value)> {
        let (ctx, sent) = cloudflare(move |method, _| json!({ "success": true, "result": if method == "GET" { there.clone() } else { Value::Null } }));
        put_kv_value(&ctx, json!({ "resourceId": "C1", "namespaceId": "n", "key": "k", "value": "two" })).unwrap();
        let sent = sent.borrow().clone();
        sent
    }

    #[test]
    fn a_new_value_keeps_the_expiry_and_the_metadata() {
        let sent = write(json!([{ "name": "k", "expiration": 1900000000, "metadata": { "a": 1 } }, { "name": "k2", "expiration": 5 }]));
        assert_eq!((sent[1].0.as_str(), sent[1].1.as_str()), ("PUT", "accounts/acc/storage/kv/namespaces/n/bulk"));
        let body: Value = serde_json::from_str(sent[1].2.as_str().unwrap()).unwrap();
        assert_eq!(body, json!([{ "key": "k", "value": "two", "expiration": 1900000000, "metadata": { "a": 1 } }]));
    }

    #[test]
    fn a_key_without_them_is_written_plainly() {
        for there in [json!([]), json!([{ "name": "k" }]), json!([{ "name": "k2", "expiration": 5 }])] {
            let sent = write(there);
            assert_eq!((sent[1].1.as_str(), &sent[1].2), ("accounts/acc/storage/kv/namespaces/n/values/k", &json!("two")));
        }
    }

    #[test]
    fn nothing_is_written_when_the_key_could_not_be_read_or_cloudflare_left_it_out() {
        let (ctx, sent) = cloudflare(|_, _| json!({ "success": false, "errors": [{ "message": "no" }] }));
        assert!(put_kv_value(&ctx, json!({ "resourceId": "C1", "namespaceId": "n", "key": "k", "value": "v" })).is_err());
        assert_eq!(sent.borrow().len(), 1);
        let (ctx, _) = cloudflare(|method, _| json!({ "success": true, "result": if method == "GET" { json!([{ "name": "k", "metadata": 1 }]) } else { json!({ "unsuccessful_keys": ["k"] }) } }));
        assert!(put_kv_value(&ctx, json!({ "resourceId": "C1", "namespaceId": "n", "key": "k", "value": "v" })).is_err());
    }

    #[test]
    fn every_bucket_is_listed() {
        let (ctx, sent) = cloudflare(|_, path| {
            let names: Vec<Value> = if path.contains("start_after") { vec![json!({ "name": "z" })] } else { (0..BUCKETS).map(|n| json!({ "name": format!("b{n:04}") })).collect() };
            json!({ "success": true, "result": { "buckets": names } })
        });
        assert_eq!(list_buckets(&ctx, json!({ "resourceId": "C1" })).unwrap().as_array().unwrap().len(), BUCKETS + 1);
        assert_eq!(sent.borrow()[1].1, "accounts/acc/r2/buckets?per_page=1000&start_after=b0999");
    }

    #[test]
    fn a_key_list_that_goes_on_says_where() {
        let (ctx, _) = cloudflare(|_, path| json!({ "success": true, "result": [{ "name": "k" }], "result_info": { "cursor": if path.contains("cursor") { "" } else { "next" } } }));
        let first = list_kv_keys(&ctx, json!({ "resourceId": "C1", "namespaceId": "n" })).unwrap();
        assert_eq!(first["cursor"], "next");
        let last = list_kv_keys(&ctx, json!({ "resourceId": "C1", "namespaceId": "n", "cursor": "next" })).unwrap();
        assert_eq!(last, json!({ "keys": [{ "name": "k" }] }));
    }
}
