//! What the list of Workers leaves out: where each answers, what it is connected to and when it runs by itself.
use crate::cf::{acct_path, cf_api, cf_api_all, enc, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

/// Every script is several requests: a call takes this many, so that the page can show the first ones early.
const MOST: usize = 10;

/// The addresses of all Workers in one go: `[{script, address, kind: "domain" | "route"}]`. The account's `workers.dev`
/// address of a script is in `listWorkerFacts`.
pub fn list_worker_addresses(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let domains = cf_api(ctx, &resource_id, &Req::get(acct_path(ctx, &resource_id, "workers/domains")?))?;
    let mut found: Vec<Value> = domains.as_array().into_iter().flatten().filter(|one| one["enabled"] != json!(false))
        .map(|one| json!({ "script": one["service"], "address": one["hostname"], "kind": "domain" })).collect();
    // Routes are kept by each zone; one that cannot be read leaves the others standing.
    for zone in cf_api_all(ctx, &resource_id, &Req::get("zones"))? {
        let Some(id) = zone["id"].as_str() else { continue };
        if let Ok(routes) = cf_api(ctx, &resource_id, &Req::get(format!("zones/{}/workers/routes", enc(id)))) {
            found.extend(routes.as_array().into_iter().flatten().filter(|one| one["script"].is_string())
                .map(|one| json!({ "script": one["script"], "address": one["pattern"], "kind": "route" })));
        }
    }
    Ok(Value::Array(found))
}

/// `[{script, address?, bindings: [{type, name, target?}], schedules}]`; one that could not be read is `{script, error}`.
/// The text of a variable stays out: it can be a secret somebody wrote in the wrong place.
pub fn list_worker_facts(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let names: Vec<&str> = params["scriptNames"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if names.is_empty() || names.len() > MOST {
        return Err(MethodError::invalid(format!("scriptNames are 1 to {MOST}")));
    }
    // An account without a workers.dev name has no such addresses.
    let own = cf_api(ctx, &resource_id, &Req::get(acct_path(ctx, &resource_id, "workers/subdomain")?)).ok()
        .and_then(|found| found["subdomain"].as_str().map(str::to_owned));
    let read = |name: &str| -> R {
        let base = acct_path(ctx, &resource_id, &format!("workers/scripts/{}", enc(name)))?;
        let settings = cf_api(ctx, &resource_id, &Req::get(format!("{base}/settings")))?;
        let bindings: Vec<Value> = settings["bindings"].as_array().into_iter().flatten().map(|one| {
            let target = ["database_id", "bucket_name", "namespace_id", "queue_name", "service", "class_name", "index_name"].iter().find_map(|key| one[*key].as_str());
            json!({ "type": one["type"], "name": one["name"], "target": target })
        }).collect();
        let schedules: Vec<Value> = cf_api(ctx, &resource_id, &Req::get(format!("{base}/schedules")))?["schedules"].as_array().into_iter().flatten()
            .map(|one| one["cron"].clone()).collect();
        let open = cf_api(ctx, &resource_id, &Req::get(format!("{base}/subdomain")))?["enabled"] == json!(true);
        let mut out = json!({ "script": name, "bindings": bindings, "schedules": schedules });
        if let (true, Some(own)) = (open, &own) {
            out["address"] = json!(format!("{name}.{own}.workers.dev"));
        }
        Ok(out)
    };
    Ok(Value::Array(names.iter().map(|name| read(name).unwrap_or_else(|error| json!({ "script": name, "error": error.message }))).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::APPLET_ID;
    use rp_applet_guest::testing::set_op_handler;

    fn ctx() -> Ctx {
        set_op_handler(|op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    let path = p["path"].as_str().unwrap().split('?').next().unwrap().to_owned();
                    let result = match path.as_str() {
                        "accounts/acc/workers/domains" => json!([{ "service": "edge", "hostname": "api.example.com", "enabled": true }]),
                        "zones" => json!([{ "id": "z1" }, { "id": "closed" }]),
                        "zones/z1/workers/routes" => json!([{ "script": "edge", "pattern": "example.com/api/*" }, { "pattern": "example.com/off/*" }]),
                        "accounts/acc/workers/subdomain" => json!({ "subdomain": "me" }),
                        "accounts/acc/workers/scripts/edge/settings" => json!({ "bindings": [
                            { "type": "d1", "name": "DB", "database_id": "d-1" }, { "type": "plain_text", "name": "KEY", "text": "hunter2" }] }),
                        "accounts/acc/workers/scripts/edge/schedules" => json!({ "schedules": [{ "cron": "0 * * * *" }] }),
                        "accounts/acc/workers/scripts/edge/subdomain" => json!({ "enabled": true }),
                        _ => return Ok(json!({ "status": 403, "ok": false, "headers": {}, "body": json!({ "success": false, "errors": [{ "message": "no access" }] }).to_string() })),
                    };
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() })
                }
                _ => Value::Null,
            })
        });
        Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) }
    }

    #[test]
    fn addresses_come_from_domains_and_routes_and_a_closed_zone_stops_nothing() {
        let found = list_worker_addresses(&ctx(), json!({ "resourceId": "C1" })).unwrap();
        assert_eq!(found, json!([
            { "script": "edge", "address": "api.example.com", "kind": "domain" },
            { "script": "edge", "address": "example.com/api/*", "kind": "route" }]));
    }

    #[test]
    fn facts_name_connections_without_the_text_of_a_variable() {
        let found = list_worker_facts(&ctx(), json!({ "resourceId": "C1", "scriptNames": ["edge", "gone"] })).unwrap();
        assert_eq!(found, json!([
            { "script": "edge", "address": "edge.me.workers.dev", "schedules": ["0 * * * *"],
              "bindings": [{ "type": "d1", "name": "DB", "target": "d-1" }, { "type": "plain_text", "name": "KEY", "target": null }] },
            { "script": "gone", "error": "no access" }]));
        assert!(!found.to_string().contains("hunter2"));
        assert!(list_worker_facts(&ctx(), json!({ "resourceId": "C1", "scriptNames": [] })).is_err());
    }
}
