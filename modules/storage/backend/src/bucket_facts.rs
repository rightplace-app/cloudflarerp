//! What the list of buckets leaves out: how much is in each, where the public reads it and what it deletes by itself.
use crate::cf::{acct_path, cf_api, enc, js_number, str_param, Req, R};
use crate::objects::list_bucket_addresses;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

/// Every bucket is four requests: a call takes this many, so that the page can show the first ones early.
const MOST: usize = 10;

/// `[{bucket, bytes, files, addresses, deletes: [{prefix, days?, date?}]}]`; one that could not be read is `{bucket, error}`.
/// Cloudflare counts now and then, so a file of the last minutes can be missing.
pub fn list_bucket_facts(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let names: Vec<&str> = params["buckets"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if names.is_empty() || names.len() > MOST {
        return Err(MethodError::invalid(format!("buckets are 1 to {MOST}")));
    }
    let read = |name: &str| -> R {
        let base = acct_path(ctx, &resource_id, &format!("r2/buckets/{}", enc(name)))?;
        let usage = cf_api(ctx, &resource_id, &Req::get(format!("{base}/usage")))?;
        // Cloudflare writes these numbers as text.
        let sum = |keys: &[&str]| keys.iter().filter_map(|key| usage.get(*key)).map(js_number).filter(|n| n.is_finite()).sum::<f64>() as u64;
        let rules = cf_api(ctx, &resource_id, &Req::get(format!("{base}/lifecycle")))?;
        let deletes: Vec<Value> = rules["rules"].as_array().into_iter().flatten()
            .filter(|rule| rule["enabled"] == json!(true) && rule["deleteObjectsTransition"].is_object())
            .map(|rule| {
                let when = &rule["deleteObjectsTransition"]["condition"];
                let prefix = rule["conditions"]["prefix"].as_str().unwrap_or_default();
                match when["maxAge"].as_f64() {
                    Some(seconds) => json!({ "prefix": prefix, "days": (seconds / 86400.0).round() as u64 }),
                    None => json!({ "prefix": prefix, "date": when["date"] }),
                }
            }).collect();
        let addresses = list_bucket_addresses(ctx, json!({ "resourceId": resource_id, "bucket": name }))?["addresses"].clone();
        Ok(json!({
            "bucket": name, "addresses": addresses, "deletes": deletes,
            "bytes": sum(&["payloadSize", "metadataSize", "infrequentAccessPayloadSize", "infrequentAccessMetadataSize"]),
            "files": sum(&["objectCount", "infrequentAccessObjectCount"]),
        }))
    };
    Ok(Value::Array(names.iter().map(|name| read(name).unwrap_or_else(|error| json!({ "bucket": name, "error": error.message }))).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::APPLET_ID;
    use rp_applet_guest::testing::set_op_handler;

    #[test]
    fn a_bucket_says_its_size_its_address_and_what_it_deletes() {
        set_op_handler(|op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    let result = match p["path"].as_str().unwrap() {
                        "accounts/acc/r2/buckets/photos/usage" => json!({ "payloadSize": "1000", "metadataSize": "24", "objectCount": "7", "infrequentAccessPayloadSize": "1", "infrequentAccessObjectCount": "1" }),
                        "accounts/acc/r2/buckets/photos/lifecycle" => json!({ "rules": [
                            { "enabled": true, "abortMultipartUploadsTransition": { "condition": { "maxAge": 604800, "type": "Age" } } },
                            { "enabled": true, "conditions": { "prefix": "tmp/" }, "deleteObjectsTransition": { "condition": { "maxAge": 2592000, "type": "Age" } } },
                            { "enabled": false, "deleteObjectsTransition": { "condition": { "maxAge": 86400, "type": "Age" } } }] }),
                        "accounts/acc/r2/buckets/photos/domains/custom" => json!({ "domains": [{ "domain": "cdn.example.com", "enabled": true, "status": { "ownership": "active", "ssl": "active" } }] }),
                        "accounts/acc/r2/buckets/photos/domains/managed" => json!({ "domain": "pub-1.r2.dev", "enabled": false }),
                        _ => return Ok(json!({ "status": 404, "ok": false, "headers": {}, "body": json!({ "success": false, "errors": [{ "message": "no bucket" }] }).to_string() })),
                    };
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() })
                }
                _ => Value::Null,
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) };
        assert_eq!(list_bucket_facts(&ctx, json!({ "resourceId": "C1", "buckets": ["photos", "gone"] })).unwrap(), json!([
            { "bucket": "photos", "bytes": 1025, "files": 8, "deletes": [{ "prefix": "tmp/", "days": 30 }],
              "addresses": [{ "url": "https://cdn.example.com", "kind": "domain", "ready": true }] },
            { "bucket": "gone", "error": "no bucket" }]));
        assert!(list_bucket_facts(&ctx, json!({ "resourceId": "C1", "buckets": [] })).is_err());
    }
}
