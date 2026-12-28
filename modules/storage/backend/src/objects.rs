//! Files in an R2 bucket: uploaded with the connection the user already has, so no key is made.
use crate::cf::{acct_path, cf_api, cf_api_page, enc, log_activity, plain_path, str_param, Req, R};
use crate::APPLET_ID;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const LARGEST: u64 = 100 * 1024 * 1024;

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

fn with_identity(resource_id: &str, mut params: Value) -> Value {
    params["resourceId"] = json!(resource_id);
    params["appletId"] = json!(APPLET_ID);
    params["manifestId"] = json!(APPLET_ID);
    params
}

/// Uploads a file its caller lent: `leaseId` is a read lease of the calling method, which this one inherits. Core copies it
/// into a file of this Applet and sends that. `upload` names the attempt.
pub fn put_object(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let (bucket, key) = (str_param(&params, "bucket")?, str_param(&params, "key")?);
    let (lease, upload, content_type) = (str_param(&params, "leaseId")?, str_param(&params, "upload")?, str_param(&params, "contentType")?);
    let path = object_path(ctx, &resource_id, &bucket, &key)?;
    plain_path(&path)?;
    let staged = stage(ctx, &resource_id, &lease, &format!("r2:{upload}"), key.rsplit('/').next().unwrap_or("file"))?;
    send(ctx, &resource_id, &bucket, &key, &path, &content_type, &staged)
}

fn stage(ctx: &Ctx, resource_id: &str, lease: &str, operation: &str, name: &str) -> R {
    Ok(ctx.op("files.stageUpload", with_identity(resource_id, json!({ "leaseId": lease, "operationId": operation, "fileName": name })))?)
}

fn release(ctx: &Ctx, artifact: &Value) {
    let _ = ctx.op("files.releaseArtifact", json!({ "artifactId": artifact }));
}

/// Sends a staged file and lets go of it.
fn send(ctx: &Ctx, resource_id: &str, bucket: &str, key: &str, path: &str, content_type: &str, staged: &Value) -> R {
    let artifact = &staged["artifactId"];
    let sent = if staged["byteLength"].as_u64().unwrap_or(0) > LARGEST {
        Err(MethodError::coded("too_large", "Cloudflare takes files up to 100 MB this way"))
    } else {
        ctx.op("http.requestAuthedArtifact", with_identity(resource_id, json!({ "method": "PUT", "path": path, "headers": { "Content-Type": content_type }, "artifactId": artifact, "timeout": 300_000 }))).map_err(MethodError::from)
    };
    // It has done its work, or the next attempt brings it again.
    release(ctx, artifact);
    let answer = sent?;
    let status = answer["status"].as_u64().unwrap_or(0);
    let said: Value = serde_json::from_str(answer["body"].as_str().unwrap_or_default()).unwrap_or(Value::Null);
    if answer["ok"] != json!(true) || said["success"] == json!(false) {
        let message = said["errors"][0]["message"].as_str().map(str::to_owned).unwrap_or_else(|| format!("Cloudflare answered {status}"));
        let code = match status { 401 | 403 => "sign_in_required", 404 => "bucket_not_found", 429 | 500..=599 => "try_later", _ => "refused" };
        return Err(MethodError::coded(code, message));
    }
    log_activity(ctx, resource_id, &format!("Uploaded {key} to R2 bucket {bucket}"));
    Ok(json!({ "key": key, "bytes": staged["byteLength"] }))
}

/// The files the person dropped on the page or picks now, copied for sending: `{files: [{artifactId, name, bytes}], refused: [{name,
/// message}]}`. Each is sent by its own call, so the page can show how far it is.
pub fn prepare_uploads(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let upload = str_param(&params, "upload")?;
    let chosen = match params["receiptId"].as_str() {
        Some(receipt) => ctx.op("localFs.claimDrop", json!({ "receiptId": receipt }))?,
        None => ctx.op("localFs.pickFiles", json!({ "title": "Upload to R2" }))?,
    };
    let list = if chosen.is_array() { &chosen } else { &chosen["files"] };
    let (mut files, mut refused) = (vec![], vec![]);
    for (n, file) in list.as_array().into_iter().flatten().enumerate() {
        let name = file["name"].as_str().or_else(|| file["path"].as_str()).unwrap_or("file").rsplit(['/', '\\']).next().unwrap_or("file").to_owned();
        match stage(ctx, &resource_id, file["leaseId"].as_str().unwrap_or_default(), &format!("r2:{upload}:{n}"), &name) {
            Ok(staged) if staged["byteLength"].as_u64().unwrap_or(0) > LARGEST => {
                release(ctx, &staged["artifactId"]);
                refused.push(json!({ "name": name, "message": "Larger than 100 MB, the most Cloudflare takes this way" }));
            }
            Ok(staged) => files.push(json!({ "artifactId": staged["artifactId"], "name": name, "bytes": staged["byteLength"] })),
            Err(error) => refused.push(json!({ "name": name, "message": error.message })),
        }
    }
    Ok(json!({ "files": files, "refused": refused }))
}

/// Sends one prepared file.
pub fn upload_prepared(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let (bucket, key) = (str_param(&params, "bucket")?, str_param(&params, "key")?);
    let (artifact, content_type) = (str_param(&params, "artifactId")?, str_param(&params, "contentType")?);
    let path = object_path(ctx, &resource_id, &bucket, &key)?;
    plain_path(&path)?;
    send(ctx, &resource_id, &bucket, &key, &path, &content_type, &json!({ "artifactId": artifact, "byteLength": params["bytes"] }))
}

/// Lets go of prepared files that are not sent after all.
pub fn discard_uploads(ctx: &Ctx, params: Value) -> R {
    for artifact in params["artifactIds"].as_array().into_iter().flatten() {
        release(ctx, artifact);
    }
    Ok(json!({ "ok": true }))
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
    // All are checked before the first goes.
    let paths = keys.iter().map(|key| object_path(ctx, &resource_id, &bucket, key)).collect::<Result<Vec<_>, _>>()?;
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

    fn file(size: &str) -> Value {
        json!({ "resourceId": "C1", "bucket": "site", "key": "2026/12/부산 1.jpg", "contentType": "image/jpeg", "upload": "u1", "leaseId": size })
    }

    #[test]
    fn a_lent_file_goes_up_and_nothing_of_it_stays() {
        let (bucket, log) = world(Rc::new(RefCell::new(200)));
        assert_eq!(put_object(&ctx(), file("2000010")).unwrap(), json!({ "key": "2026/12/부산 1.jpg", "bytes": 2_000_010 }));
        let (path, one) = bucket.borrow().iter().next().map(|(path, one)| (path.clone(), one.clone())).unwrap();
        assert!(path.ends_with("accounts/acc/r2/buckets/site/objects/2026/12/%EB%B6%80%EC%82%B0%201.jpg"), "{path}");
        assert_eq!(one, ("image/jpeg".to_owned(), 2_000_010));
        assert_eq!(log.borrow()[log.borrow().len() - 2..], ["files.releaseArtifact", "Uploaded 2026/12/부산 1.jpg to R2 bucket site"]);
    }

    #[test]
    fn what_is_wrong_is_said() {
        let status = Rc::new(RefCell::new(200));
        let (_, log) = world(status.clone());
        let code = |params: Value| put_object(&ctx(), params).unwrap_err().code.unwrap_or_default();
        assert_eq!((code(file("200000000")).as_str(), code(file("stale")).as_str()), ("too_large", "permission_denied"));
        for key in ["../x.jpg", "/x.jpg", "a//b", ""] {
            let mut params = file("30");
            params["key"] = json!(key);
            assert!(put_object(&ctx(), params).is_err(), "{key}");
        }
        for (answer, expected) in [(403, "sign_in_required"), (404, "bucket_not_found"), (503, "try_later"), (400, "refused")] {
            *status.borrow_mut() = answer;
            assert_eq!(code(file("30")), expected);
            assert_eq!(log.borrow().last().unwrap(), "files.releaseArtifact");
        }
    }

    #[test]
    fn files_go_and_the_addresses_are_told() {
        let (_, log) = world(Rc::new(RefCell::new(200)));
        assert_eq!(delete_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "site", "keys": ["a/b.jpg", "c.jpg"] })).unwrap(), json!({ "deleted": ["a/b.jpg", "c.jpg"], "failed": [] }));
        // One line for both.
        assert_eq!(log.borrow().iter().filter(|line| line.starts_with("Deleted")).collect::<Vec<_>>(), ["Deleted 2 files from R2 bucket site"]);
        assert!(delete_objects(&ctx(), json!({ "resourceId": "C1", "bucket": "site", "keys": ["a", "../b"] })).is_err());
        assert_eq!(list_bucket_addresses(&ctx(), json!({ "resourceId": "C1", "bucket": "site" })).unwrap()["addresses"], json!([
            { "url": "https://files.acme.test", "kind": "domain", "ready": true }, { "url": "https://new.acme.test", "kind": "domain", "ready": false }, { "url": "https://pub-1.r2.dev", "kind": "trial", "ready": true }]));
    }

    #[test]
    fn dropped_files_are_prepared_sent_one_by_one_or_let_go() {
        let done: Rc<RefCell<Vec<String>>> = Default::default();
        let log = done.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "localFs.claimDrop" => json!([{ "leaseId": "10", "name": "a b.png" }, { "leaseId": (LARGEST + 1).to_string(), "path": "/x/film.mov" }]),
                "localFs.pickFiles" => Value::Null,
                "files.stageUpload" => json!({ "artifactId": p["operationId"], "byteLength": p["leaseId"].as_str().unwrap().parse::<u64>().unwrap() }),
                "files.releaseArtifact" => { log.borrow_mut().push(format!("release {}", p["artifactId"].as_str().unwrap())); Value::Null }
                "http.requestAuthedArtifact" => { log.borrow_mut().push(format!("send {} as {}", p["artifactId"].as_str().unwrap(), p["path"].as_str().unwrap())); json!({ "status": 200, "ok": true, "body": "{\"success\":true}" }) }
                _ => Value::Null,
            })
        });
        let prepared = prepare_uploads(&ctx(), json!({ "resourceId": "C1", "upload": "u", "receiptId": "DROP" })).unwrap();
        assert_eq!(prepared["files"], json!([{ "artifactId": "r2:u:0", "name": "a b.png", "bytes": 10 }]));
        assert_eq!(prepared["refused"][0]["name"], "film.mov");
        upload_prepared(&ctx(), json!({ "resourceId": "C1", "bucket": "media", "key": "2026/a b.png", "contentType": "image/png", "artifactId": "r2:u:0", "bytes": 10 })).unwrap();
        discard_uploads(&ctx(), json!({ "artifactIds": ["r2:x:1"] })).unwrap();
        assert_eq!(done.borrow()[..], ["release r2:u:1", "send r2:u:0 as accounts/acc/r2/buckets/media/objects/2026/a%20b.png", "release r2:u:0", "release r2:x:1"]);
        assert_eq!(prepare_uploads(&ctx(), json!({ "resourceId": "C1", "upload": "u" })).unwrap(), json!({ "files": [], "refused": [] })); // the picker was closed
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
}
