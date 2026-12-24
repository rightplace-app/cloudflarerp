//! Files in an R2 bucket: uploaded with the connection the user already has, so no key is made.
use crate::cf::{acct_path, cf_api, enc, log_activity, plain_path, str_param, Req, R};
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
    let name = key.rsplit('/').next().unwrap_or("file");
    let staged = ctx.op("files.stageUpload", with_identity(&resource_id, json!({ "leaseId": lease, "operationId": format!("r2:{upload}"), "fileName": name })))?;
    let artifact = staged["artifactId"].clone();
    let sent = if staged["byteLength"].as_u64().unwrap_or(0) > LARGEST {
        Err(MethodError::coded("too_large", "Cloudflare takes files up to 100 MB this way"))
    } else {
        ctx.op("http.requestAuthedArtifact", with_identity(&resource_id, json!({ "method": "PUT", "path": path, "headers": { "Content-Type": content_type }, "artifactId": artifact, "timeout": 300_000 }))).map_err(MethodError::from)
    };
    // It has done its work, or the next attempt brings it again.
    let _ = ctx.op("files.releaseArtifact", json!({ "artifactId": artifact }));
    let answer = sent?;
    let status = answer["status"].as_u64().unwrap_or(0);
    let said: Value = serde_json::from_str(answer["body"].as_str().unwrap_or_default()).unwrap_or(Value::Null);
    if answer["ok"] != json!(true) || said["success"] == json!(false) {
        let message = said["errors"][0]["message"].as_str().map(str::to_owned).unwrap_or_else(|| format!("Cloudflare answered {status}"));
        let code = match status { 401 | 403 => "sign_in_required", 404 => "bucket_not_found", 429 | 500..=599 => "try_later", _ => "refused" };
        return Err(MethodError::coded(code, message));
    }
    log_activity(ctx, &resource_id, &format!("Uploaded {key} to R2 bucket {bucket}"));
    Ok(json!({ "key": key, "bytes": staged["byteLength"] }))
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
}
