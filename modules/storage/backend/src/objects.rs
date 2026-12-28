//! Files in an R2 bucket: uploaded with the connection the user already has, so no key is made.
use crate::cf::{acct_path, cf_api, cf_api_page, enc, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

fn invalid<T>(message: &str) -> Result<T, MethodError> {
    Err(MethodError::invalid(message))
}

/// `2026/12/harbour.jpg`, each part encoded, the slashes kept.
fn key_path(key: &str) -> Result<String, MethodError> {
    if key.is_empty() || key.len() > 1024 || key.starts_with('/') || key.split('/').any(|part| part.is_empty() || part == "." || part == "..") || key.chars().any(char::is_control) {
        return invalid("key is a path such as 2026/12/harbour.jpg");
    }
    Ok(key.split('/').map(enc).collect::<Vec<_>>().join("/"))
}

fn object_path(ctx: &Ctx, resource_id: &str, bucket: &str, key: &str) -> Result<String, MethodError> {
    acct_path(ctx, resource_id, &format!("r2/buckets/{}/objects/{}", enc(bucket), key_path(key)?))
}

/// Uploads a file its caller lent: `leaseId` is a read lease of the calling method. The main Applet does it: Core keeps a file for
/// sending only for the Applet that owns the Resource. `upload` names the attempt.
pub fn put_object(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("methods.invoke", json!({ "name": "@rightplace/cloudflare-core.uploadLent", "params": params }))?)
}

/// One folder of a bucket, 1000 entries at a time: `{objects, folders, cursor?}`. A folder is what stands before the next slash.
pub fn list_objects(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, &format!("r2/buckets/{}/objects", enc(&str_param(&params, "bucket")?)))?;
    let mut req = Req::get(path).query("per_page", 1000).query("delimiter", "/");
    for field in ["prefix", "cursor"] {
        if let Some(value) = params[field].as_str().filter(|value| !value.is_empty()) {
            req = req.query(field, value);
        }
    }
    let (found, info) = cf_api_page(ctx, &resource_id, &req)?;
    let objects: Vec<Value> = found.as_array().into_iter().flatten().map(|one| json!({
        "key": one["key"], "size": one["size"], "modified": one["last_modified"], "contentType": one["http_metadata"]["contentType"], "storageClass": one["storage_class"],
    })).collect();
    let mut out = json!({ "objects": objects, "folders": if info["delimited"].is_array() { info["delimited"].clone() } else { json!([]) } });
    if let Some(cursor) = info["cursor"].as_str().filter(|cursor| !cursor.is_empty() && info["is_truncated"] != json!(false)) {
        out["cursor"] = json!(cursor);
    }
    Ok(out)
}

/// Takes files away. One that is not there is no failure.
pub fn delete_objects(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let bucket = str_param(&params, "bucket")?;
    let keys: Vec<&str> = params["keys"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if keys.is_empty() || keys.len() > 100 {
        return invalid("keys are 1 to 100");
    }
    // All are checked before the first goes. `2026/` is the empty object some tools keep for a folder.
    let path_of = |key: &str| match key.strip_suffix('/') {
        Some(folder) => object_path(ctx, &resource_id, &bucket, folder).map(|path| format!("{path}%2F")),
        None => object_path(ctx, &resource_id, &bucket, key),
    };
    let paths = keys.iter().map(|key| path_of(key)).collect::<Result<Vec<_>, _>>()?;
    let (mut gone, mut failed) = (vec![], vec![]);
    for (key, path) in keys.iter().zip(paths) {
        match cf_api(ctx, &resource_id, &Req::new("DELETE", path)) {
            Ok(_) => gone.push(*key),
            Err(error) if error.message.contains("does not exist") => gone.push(*key),
            Err(error) => failed.push(json!({ "key": key, "message": error.message })),
        }
    }
    // One line for the call, however many keys it had.
    if !gone.is_empty() {
        log_activity(ctx, &resource_id, &format!("Deleted {} from R2 bucket {bucket}", if let [one] = &gone[..] { (*one).to_owned() } else { format!("{} files", gone.len()) }));
    }
    Ok(json!({ "deleted": gone, "failed": failed }))
}

/// Where the public can read a bucket: `{addresses: [{url, kind: "domain" | "trial", ready}]}`. `trial` is Cloudflare's own
/// r2.dev address, which it limits and does not mean for a website in use.
pub fn list_bucket_addresses(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let base = acct_path(ctx, &resource_id, &format!("r2/buckets/{}/domains", enc(&str_param(&params, "bucket")?)))?;
    let own = cf_api(ctx, &resource_id, &Req::get(format!("{base}/custom")))?;
    let mut addresses: Vec<Value> = own["domains"].as_array().into_iter().flatten().filter(|one| one["enabled"] == json!(true)).filter_map(|one| {
        let ready = one["status"]["ownership"] == "active" && one["status"]["ssl"] == "active";
        Some(json!({ "url": format!("https://{}", one["domain"].as_str()?), "kind": "domain", "ready": ready }))
    }).collect();
    let trial = cf_api(ctx, &resource_id, &Req::get(format!("{base}/managed")))?;
    if let Some(domain) = trial["domain"].as_str().filter(|_| trial["enabled"] == json!(true)) {
        addresses.push(json!({ "url": format!("https://{domain}"), "kind": "trial", "ready": true }));
    }
    Ok(json!({ "addresses": addresses }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::APPLET_ID;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

    type Files = Rc<RefCell<BTreeMap<String, (String, u64)>>>;

    fn ctx() -> Ctx {
        Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) }
    }

    /// Core and Cloudflare in small: staged files by operation, and a bucket.
    fn world(status: Rc<RefCell<u64>>) -> (Files, Rc<RefCell<Vec<String>>>) {
        let (bucket, log): (Files, Rc<RefCell<Vec<String>>>) = Default::default();
        let (inside, telling) = (bucket.clone(), log.clone());
        let mut staged: BTreeMap<String, u64> = BTreeMap::new();
        set_op_handler(move |op, p| {
            telling.borrow_mut().push(if op == "eventEmit" { p["payload"]["message"].as_str().unwrap().to_owned() } else { op.to_owned() });
            Ok(match op {
                "eventEmit" => Value::Null,
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "files.stageUpload" => {
                    let id = p["operationId"].as_str().unwrap().to_owned();
                    let size = p["leaseId"].as_str().unwrap().parse().map_err(|_| ("permission_denied".to_owned(), "file lease is stale".to_owned()))?;
                    staged.insert(id.clone(), size);
                    json!({ "artifactId": id, "byteLength": size })
                }
                "files.releaseArtifact" => { staged.remove(p["artifactId"].as_str().unwrap()).unwrap(); Value::Null },
                "http.requestAuthedArtifact" => {
                    let status = *status.borrow();
                    let ok = status == 200;
                    if ok { inside.borrow_mut().insert(p["path"].as_str().unwrap().to_owned(), (p["headers"]["Content-Type"].as_str().unwrap().to_owned(), staged[p["artifactId"].as_str().unwrap()])); }
                    json!({ "status": status, "ok": ok, "headers": {}, "body": json!({ "success": ok, "errors": if ok { json!([]) } else { json!([{ "message": "no" }]) } }).to_string() })
                }
                "http.requestAuthed" => {
                    let path = p["path"].as_str().unwrap();
                    let result = if p["method"] == "DELETE" { inside.borrow_mut().remove(path); json!({}) }
                        else if path.ends_with("/custom") { json!({ "domains": [{ "domain": "files.acme.test", "enabled": true, "status": { "ownership": "active", "ssl": "active" } }, { "domain": "new.acme.test", "enabled": true, "status": { "ownership": "pending", "ssl": "initializing" } }, { "domain": "off.acme.test", "enabled": false }] }) }
                        else { json!({ "domain": "pub-1.r2.dev", "enabled": true }) };
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() })
                }
                other => panic!("unexpected {other}"),
            })
        });
        (bucket, log)
    }



    #[test]
    fn files_go_and_the_addresses_are_told() {
        let (_, log) = world(Rc::new(RefCell::new(200)));
        assert_eq!(delete_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "site", "keys": ["a/b.jpg", "c.jpg"] })).unwrap(), json!({ "deleted": ["a/b.jpg", "c.jpg"], "failed": [] }));
        // One line for both.
        assert_eq!(log.borrow().iter().filter(|line| line.starts_with("Deleted")).collect::<Vec<_>>(), ["Deleted 2 files from R2 bucket site"]);
        assert!(delete_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "site", "keys": ["a", "../b"] })).is_err());
        assert_eq!(delete_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "site", "keys": ["2026/"] })).unwrap()["deleted"], json!(["2026/"]));
        assert_eq!(list_bucket_addresses(&ctx(), json!({ "resourceId": "C1", "bucket": "site" })).unwrap()["addresses"], json!([
            { "url": "https://files.acme.test", "kind": "domain", "ready": true }, { "url": "https://new.acme.test", "kind": "domain", "ready": false }, { "url": "https://pub-1.r2.dev", "kind": "trial", "ready": true }]));
    }


    #[test]
    fn a_folder_lists_its_files_its_folders_and_where_it_goes_on() {
        let asked: Rc<RefCell<Vec<String>>> = Default::default();
        let seen = asked.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    seen.borrow_mut().push(p["path"].as_str().unwrap().to_owned());
                    let body = json!({ "success": true, "result": [{ "key": "2026/a.png", "size": 5, "last_modified": "2026-12-01T00:00:00Z", "http_metadata": { "contentType": "image/png" } }], "result_info": { "delimited": ["2026/12/"], "is_truncated": true, "cursor": "next" } });
                    json!({ "status": 200, "ok": true, "headers": {}, "body": body.to_string() })
                }
                _ => Value::Null,
            })
        });
        let out = list_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "media", "prefix": "2026/" })).unwrap();
        assert_eq!((&out["folders"], &out["cursor"], &out["objects"][0]["contentType"]), (&json!(["2026/12/"]), &json!("next"), &json!("image/png")));
        assert_eq!(asked.borrow()[0], "accounts/acc/r2/buckets/media/objects?per_page=1000&delimiter=%2F&prefix=2026%2F");
    }

    #[test]
    fn a_lent_file_is_sent_by_the_main_applet() {
        let given = json!({ "resourceId": "C1", "bucket": "site", "key": "a.jpg", "contentType": "image/jpeg", "leaseId": "L", "upload": "u" });
        let expected = given.clone();
        set_op_handler(move |op, p| {
            assert_eq!((op, &p["name"], &p["params"]), ("methods.invoke", &json!("@rightplace/cloudflare-core.uploadLent"), &expected));
            Err::<Value, _>(("too_large".to_owned(), "no".to_owned()))
        });
        assert_eq!(put_object(&ctx(), given).unwrap_err().code.as_deref(), Some("too_large")); // the code goes through to the caller
    }
}
