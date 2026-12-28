//! `@rightplace/cloudflare-dns` methods in Rust (profile `portable-wasm-v1`,
//! desktop-design.md §21): zones, DNS records, zone settings, cache purge.
//!
//! A port of `../src/methods/index.ts` over the Cloudflare helper of
//! `shared/cloudflare/lib/api.ts` (see `cf.rs`). Host access is
//! `http.requestAuthed`, `eventEmit`, with the
//! params the Node sidecar sent through `host-ctx.ts`.

mod cf;
mod rules;

use cf::{cf_api, cf_api_all, js_string, log_activity, str_param, truthy, Req, R};
use rules::{add_mail_address, delete_mail_forward, delete_rule, enable_mail_forwarding, get_mail_forwarding, list_firewall_rules, list_redirects, save_firewall_rule, save_mail_forward, save_redirect};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-dns";

rp_applet_guest::methods! {
    health => health,
    syncZones => sync_zones,
    listZones => list_zones,
    getZone => get_zone,
    getZoneSettings => get_zone_settings,
    updateZoneSetting => update_zone_setting,
    purgeCache => purge_cache,
    syncDnsRecords => sync_dns_records,
    listDnsRecords => list_dns_records,
    createDnsRecord => create_dns_record,
    updateDnsRecord => update_dns_record,
    deleteDnsRecord => delete_dns_record,
    changeDnsRecords => change_dns_records,
    listRedirects => list_redirects,
    saveRedirect => save_redirect,
    listFirewallRules => list_firewall_rules,
    saveFirewallRule => save_firewall_rule,
    deleteRule => delete_rule,
    getMailForwarding => get_mail_forwarding,
    saveMailForward => save_mail_forward,
    deleteMailForward => delete_mail_forward,
    addMailAddress => add_mail_address,
    enableMailForwarding => enable_mail_forwarding,
}

fn do_sync_zones(ctx: &Ctx, resource_id: &str) -> Result<usize, MethodError> {
    let zones = cf_api_all(ctx, resource_id, &Req::get("zones"))?;
    Ok(zones.len())
}

fn do_sync_records(ctx: &Ctx, resource_id: &str, zone_id: &str) -> Result<usize, MethodError> {
    let records = cf_api_all(ctx, resource_id, &Req::get(format!("zones/{zone_id}/dns_records")))?;
    Ok(records.len())
}

fn health(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

fn sync_zones(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(json!({ "count": do_sync_zones(ctx, &resource_id)? }))
}

fn list_zones(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get("zones"))?))
}

fn get_zone(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    cf_api(ctx, &resource_id, &Req::get(format!("zones/{zone_id}")))
}

fn get_zone_settings(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    cf_api(ctx, &resource_id, &Req::get(format!("zones/{zone_id}/settings")))
}

fn update_zone_setting(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let setting_id = str_param(&params, "settingId")?;
    // `{ value }` drops an undefined value; the message prints it as "undefined".
    let value = params.get("value");
    let mut body = Map::new();
    if let Some(v) = value {
        body.insert("value".into(), v.clone());
    }
    let result = cf_api(
        ctx,
        &resource_id,
        &Req::new("PATCH", format!("zones/{zone_id}/settings/{setting_id}")).body(Value::Object(body)),
    )?;
    let shown = value.map(|v| v.to_string()).unwrap_or_else(|| "undefined".to_owned());
    log_activity(ctx, &resource_id, &format!("Cloudflare zone setting {setting_id} → {shown}"));
    Ok(result)
}

fn purge_cache(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let files = params.get("files").and_then(Value::as_array).filter(|f| !f.is_empty());
    let body = match files {
        Some(files) => json!({ "files": files }),
        None => json!({ "purge_everything": true }),
    };
    let result = cf_api(ctx, &resource_id, &Req::new("POST", format!("zones/{zone_id}/purge_cache")).body(body))?;
    let message = match files {
        Some(files) => format!("Purged {} URLs from Cloudflare cache", files.len()),
        None => "Purged entire Cloudflare zone cache".to_owned(),
    };
    log_activity(ctx, &resource_id, &message);
    Ok(result)
}

fn sync_dns_records(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    Ok(json!({ "count": do_sync_records(ctx, &resource_id, &zone_id)? }))
}

fn list_dns_records(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(format!("zones/{zone_id}/dns_records")))?))
}

/// `recordBody`: `ttl ?? 1`, `proxied ?? false`, `priority` when defined,
/// `comment` when truthy.
fn record_body(p: &Value) -> Value {
    let field = |key: &str| p.get(key).cloned();
    let mut body = Map::new();
    for key in ["type", "name", "content"] {
        if let Some(v) = field(key) {
            body.insert(key.into(), v);
        }
    }
    body.insert("ttl".into(), field("ttl").filter(|v| !v.is_null()).unwrap_or(json!(1)));
    body.insert("proxied".into(), field("proxied").filter(|v| !v.is_null()).unwrap_or(json!(false)));
    if let Some(priority) = field("priority") {
        body.insert("priority".into(), priority);
    }
    if let Some(comment) = field("comment").filter(truthy) {
        body.insert("comment".into(), comment);
    }
    with_data(body, p)
}

/// SRV and CAA records are written as `data`; Cloudflare makes their content from it, and an SRV record's
/// priority is in it.
fn with_data(mut body: Map<String, Value>, p: &Value) -> Value {
    if let Some(data) = p.get("data").filter(|data| data.is_object()) {
        body.remove("content");
        body.remove("priority");
        body.insert("data".into(), data.clone());
    }
    Value::Object(body)
}

/// What an edit sends: only the fields it was given. PATCH keeps the rest of the record (comment, tags, TTL, proxy).
fn record_changes(p: &Value) -> Value {
    let mut body = Map::new();
    for key in ["type", "name", "content", "ttl", "proxied", "priority", "comment"] {
        if let Some(v) = p.get(key).filter(|v| !v.is_null()) {
            body.insert(key.into(), v.clone());
        }
    }
    with_data(body, p)
}

fn create_dns_record(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let record = cf_api(ctx, &resource_id, &Req::new("POST", format!("zones/{zone_id}/dns_records")).body(record_body(&params)))?;
    let kind = js_string(params.get("type").unwrap_or(&Value::Null));
    let name = js_string(params.get("name").unwrap_or(&Value::Null));
    log_activity(ctx, &resource_id, &format!("Created DNS {kind} record {name}"));
    Ok(record)
}

fn update_dns_record(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let record_id = str_param(&params, "recordId")?;
    let record = cf_api(
        ctx,
        &resource_id,
        &Req::new("PATCH", format!("zones/{zone_id}/dns_records/{record_id}")).body(record_changes(&params)),
    )?;
    let name = js_string(params.get("name").unwrap_or(&Value::Null));
    log_activity(ctx, &resource_id, &format!("Updated DNS record {name}"));
    Ok(record)
}

/// Many changes in one call: Cloudflare makes all of them or, when it refuses one, none.
fn change_dns_records(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let list = |key: &str| params.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let with_id = |item: &Value, mut change: Value| -> Result<Value, MethodError> {
        let id = item["id"].as_str().filter(|id| !id.is_empty()).ok_or_else(|| MethodError::invalid("every change and deletion needs the record's id"))?;
        change["id"] = json!(id);
        Ok(change)
    };
    let deletes = list("deletes").iter().map(|item| with_id(item, json!({}))).collect::<Result<Vec<_>, _>>()?;
    let patches = list("patches").iter().map(|item| with_id(item, record_changes(item))).collect::<Result<Vec<_>, _>>()?;
    let posts: Vec<Value> = list("posts").iter().map(|item| {
        let mut record = record_body(item);
        if let Some(tags) = item["tags"].as_array().filter(|tags| !tags.is_empty()) {
            record["tags"] = json!(tags);
        }
        record
    }).collect();
    let counts = [(deletes.len(), "deleted"), (patches.len(), "changed"), (posts.len(), "added")];
    if counts.iter().all(|(count, _)| *count == 0) {
        return Err(MethodError::invalid("nothing to change: give deletes, patches or posts"));
    }
    let body = json!({ "deletes": deletes, "patches": patches, "posts": posts });
    let done = cf_api(ctx, &resource_id, &Req::new("POST", format!("zones/{zone_id}/dns_records/batch")).body(body))?;
    let said: Vec<String> = counts.iter().filter(|(count, _)| *count > 0).map(|(count, what)| format!("{count} {what}")).collect();
    log_activity(ctx, &resource_id, &format!("DNS records: {}", said.join(", ")));
    Ok(done)
}

fn delete_dns_record(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let zone_id = str_param(&params, "zoneId")?;
    let record_id = str_param(&params, "recordId")?;
    let result = cf_api(ctx, &resource_id, &Req::new("DELETE", format!("zones/{zone_id}/dns_records/{record_id}")))?;
    log_activity(ctx, &resource_id, "Deleted DNS record");
    Ok(result)
}


#[cfg(test)]
mod update_tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    #[test]
    fn an_edit_leaves_what_it_does_not_name() {
        let sent: Rc<RefCell<Vec<Value>>> = Default::default();
        let seen = sent.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "http.requestAuthed" => {
                    seen.borrow_mut().push(p.clone());
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": {} }).to_string() })
                }
                _ => Value::Null,
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) };
        update_dns_record(&ctx, json!({ "resourceId": "C1", "zoneId": "z", "recordId": "r", "type": "A", "name": "www", "content": "192.0.2.2" })).unwrap();
        let first = &sent.borrow()[0];
        assert_eq!(first["method"], "PATCH");
        let body: Value = match &first["body"] { Value::String(text) => serde_json::from_str(text).unwrap(), other => other.clone() };
        assert_eq!(body, json!({ "type": "A", "name": "www", "content": "192.0.2.2" }));
    }

    #[test]
    fn a_record_given_as_data_sends_no_content() {
        let data = json!({ "priority": 1, "weight": 5, "port": 5060, "target": "sip.example.com" });
        let given = json!({ "type": "SRV", "name": "_sip._tcp", "content": "x", "priority": 9, "data": data });
        assert_eq!(record_changes(&given), json!({ "type": "SRV", "name": "_sip._tcp", "data": data }));
        assert_eq!(record_body(&given), json!({ "type": "SRV", "name": "_sip._tcp", "ttl": 1, "proxied": false, "data": data }));
    }
    #[test]
    fn many_changes_go_out_as_one_call() {
        let sent: Rc<RefCell<Vec<Value>>> = Default::default();
        let seen = sent.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "http.requestAuthed" => {
                    seen.borrow_mut().push(p.clone());
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": { "posts": [{ "id": "new" }] } }).to_string() })
                }
                _ => Value::Null,
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) };
        let call = |changes: Value| {
            let mut params = changes;
            params["resourceId"] = json!("C1");
            params["zoneId"] = json!("z");
            change_dns_records(&ctx, params)
        };
        assert!(call(json!({})).is_err());
        assert!(call(json!({ "deletes": [{}] })).is_err());
        assert!(sent.borrow().is_empty());
        let done = call(json!({
            "deletes": [{ "id": "a", "name": "not needed" }],
            "patches": [{ "id": "b", "content": "192.0.2.2" }],
            "posts": [{ "type": "TXT", "name": "x", "content": "v", "comment": "why", "tags": ["t:1"] }],
        })).unwrap();
        assert_eq!(done["posts"][0]["id"], "new");
        assert_eq!((&sent.borrow()[0]["method"], &sent.borrow()[0]["path"]), (&json!("POST"), &json!("zones/z/dns_records/batch")));
        let body: Value = serde_json::from_str(sent.borrow()[0]["body"].as_str().unwrap()).unwrap();
        assert_eq!(body, json!({
            "deletes": [{ "id": "a" }],
            "patches": [{ "id": "b", "content": "192.0.2.2" }],
            "posts": [{ "type": "TXT", "name": "x", "content": "v", "ttl": 1, "proxied": false, "comment": "why", "tags": ["t:1"] }],
        }));
    }
}
