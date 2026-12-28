//! Files on their way into an R2 bucket. Core keeps a copy for sending only for the Applet that owns the Resource, and that is this
//! one: the storage module, its page and other Applets come here.
use crate::cf::log_activity;
use crate::js::encode_uri_component as enc;
use crate::{APPLET_ID, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const LARGEST: u64 = 100 * 1024 * 1024;
/// What an agent sends along with its call: RightPlace keeps a call that waits for the person up to 8 MB.
const LARGEST_WRITTEN: usize = 5 * 1024 * 1024;
/// Core takes a megabyte at once.
const PIECE: usize = 768 * 1024;

fn invalid<T>(message: &str) -> Result<T, MethodError> {
    Err(MethodError::invalid(message))
}

fn str_param(params: &Value, key: &str) -> Result<String, MethodError> {
    params[key].as_str().filter(|value| !value.is_empty()).map(str::to_owned).ok_or_else(|| MethodError::invalid(format!("{key} is required")))
}

/// `2026/12/harbour.jpg`, each part encoded, the slashes kept.
fn key_path(key: &str) -> Result<String, MethodError> {
    if key.is_empty() || key.len() > 1024 || key.starts_with('/') || key.split('/').any(|part| part.is_empty() || part == "." || part == "..") || key.chars().any(char::is_control) {
        return invalid("key is a path such as 2026/12/harbour.jpg");
    }
    Ok(key.split('/').map(enc).collect::<Vec<_>>().join("/"))
}

fn object_path(ctx: &Ctx, resource_id: &str, bucket: &str, key: &str) -> Result<String, MethodError> {
    let connection = ctx.op("cloudServers.connection", json!({ "resourceId": resource_id }))?;
    let Some(account) = connection["selectedAccountId"].as_str().filter(|id| !id.is_empty()) else {
        return Err(MethodError::new("No Cloudflare account is chosen. Open the Cloudflare Applet and choose one."));
    };
    if bucket.is_empty() || bucket == "." || bucket == ".." {
        return invalid("bucket is a name");
    }
    Ok(format!("accounts/{account}/r2/buckets/{}/objects/{}", enc(bucket), key_path(key)?))
}

fn with_identity(resource_id: &str, mut params: Value) -> Value {
    params["resourceId"] = json!(resource_id);
    params["appletId"] = json!(APPLET_ID);
    params["manifestId"] = json!(APPLET_ID);
    params
}

/// Uploads a file its caller lent: `leaseId` is a read lease of the calling method, which this one inherits. Core copies it
/// into a file of this Applet and sends that. `upload` names the attempt.
pub fn upload_lent(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let (bucket, key) = (str_param(&params, "bucket")?, str_param(&params, "key")?);
    let (lease, upload, content_type) = (str_param(&params, "leaseId")?, str_param(&params, "upload")?, str_param(&params, "contentType")?);
    let path = object_path(ctx, &resource_id, &bucket, &key)?;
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
    send(ctx, &resource_id, &bucket, &key, &path, &content_type, &json!({ "artifactId": artifact, "byteLength": params["bytes"] }))
}

/// What a file is by the end of its name; browsers show or save it by that.
fn type_of(key: &str) -> &'static str {
    let end = key.rsplit('/').next().and_then(|name| name.rsplit_once('.')).map(|(_, end)| end.to_ascii_lowercase()).unwrap_or_default();
    match end.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "txt" | "log" => "text/plain; charset=utf-8",
        "md" => "text/markdown; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

/// Whether there is a file at this place now.
pub fn is_there(ctx: &Ctx, resource_id: &str, bucket: &str, key: &str) -> crate::cf::T<bool> {
    let connection = crate::cf::op(ctx, "cloudServers.connection", json!({ "resourceId": resource_id }))?;
    let req = crate::cf::Req { query: vec![("prefix".into(), key.into()), ("per_page".into(), "10".into())], at_most: Some(4_000), ..crate::cf::Req::get(format!("accounts/{}/r2/buckets/{}/objects", connection["selectedAccountId"].as_str().unwrap_or_default(), enc(bucket))) };
    // The shortest name with this beginning comes first.
    Ok(crate::cf::cf_api(ctx, resource_id, &req)?.unwrap_or(Value::Null).as_array().into_iter().flatten().any(|one| one["key"] == key))
}

/// Puts a file an agent wrote or read into a bucket: `text`, or `base64` for anything else.
pub fn upload_r2_file(ctx: &Ctx, params: Value) -> R {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    let resource_id = str_param(&params, "resourceId")?;
    let (bucket, key) = (str_param(&params, "bucket")?, str_param(&params, "key")?);
    let bytes = match (params["text"].as_str(), params["base64"].as_str()) {
        (Some(text), None) => text.as_bytes().to_vec(),
        (None, Some(data)) => STANDARD.decode(data.trim()).map_err(|_| MethodError::invalid("base64 is not valid"))?,
        _ => return invalid("Give either text or base64"),
    };
    if bytes.is_empty() || bytes.len() > LARGEST_WRITTEN {
        return Err(MethodError::coded("too_large", "This way takes files from 1 byte to 5 MB. The person drops a larger one on the bucket's page."));
    }
    let path = object_path(ctx, &resource_id, &bucket, &key)?;
    if params["replace"] != true && is_there(ctx, &resource_id, &bucket, &key)? {
        return Err(MethodError::coded("already_there", format!("{key} is in the bucket already. Send replace: true to put this in its place, or take another key.")));
    }
    let digest: String = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    let name = key.rsplit('/').next().unwrap_or("file");
    let opened = ctx.op("files.beginArtifact", with_identity(&resource_id, json!({ "operationId": format!("r2:{}", rp_applet_guest::uuid_v4()), "fileName": name, "byteLength": bytes.len(), "contentDigest": digest })))?;
    for (at, piece) in bytes.chunks(PIECE).enumerate() {
        let sent = ctx.op("files.appendArtifact", json!({ "writeSessionId": opened["writeSessionId"], "offset": at * PIECE, "dataBase64": STANDARD.encode(piece) }));
        if let Err(error) = sent {
            let _ = ctx.op("files.abortArtifact", json!({ "writeSessionId": opened["writeSessionId"] }));
            return Err(error.into());
        }
    }
    let staged = ctx.op("files.commitArtifact", json!({ "writeSessionId": opened["writeSessionId"] }))?;
    let content_type = params["contentType"].as_str().filter(|text| !text.is_empty()).unwrap_or_else(|| type_of(&key));
    send(ctx, &resource_id, &bucket, &key, &path, content_type, &json!({ "artifactId": staged["artifactId"], "byteLength": bytes.len() }))
}

/// Lets go of prepared files that are not sent after all.
pub fn discard_uploads(ctx: &Ctx, params: Value) -> R {
    for artifact in params["artifactIds"].as_array().into_iter().flatten() {
        release(ctx, artifact);
    }
    Ok(json!({ "ok": true }))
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
        assert_eq!(upload_lent(&ctx(), file("2000010")).unwrap(), json!({ "key": "2026/12/부산 1.jpg", "bytes": 2_000_010 }));
        let (path, one) = bucket.borrow().iter().next().map(|(path, one)| (path.clone(), one.clone())).unwrap();
        assert!(path.ends_with("accounts/acc/r2/buckets/site/objects/2026/12/%EB%B6%80%EC%82%B0%201.jpg"), "{path}");
        assert_eq!(one, ("image/jpeg".to_owned(), 2_000_010));
        assert_eq!(log.borrow()[log.borrow().len() - 2..], ["files.releaseArtifact", "Uploaded 2026/12/부산 1.jpg to R2 bucket site"]);
    }

    #[test]
    fn what_is_wrong_is_said() {
        let status = Rc::new(RefCell::new(200));
        let (_, log) = world(status.clone());
        let code = |params: Value| upload_lent(&ctx(), params).unwrap_err().code.unwrap_or_default();
        assert_eq!((code(file("200000000")).as_str(), code(file("stale")).as_str()), ("too_large", "permission_denied"));
        for key in ["../x.jpg", "/x.jpg", "a//b", ""] {
            let mut params = file("30");
            params["key"] = json!(key);
            assert!(upload_lent(&ctx(), params).is_err(), "{key}");
        }
        for (answer, expected) in [(403, "sign_in_required"), (404, "bucket_not_found"), (503, "try_later"), (400, "refused")] {
            *status.borrow_mut() = answer;
            assert_eq!(code(file("30")), expected);
            assert_eq!(log.borrow().last().unwrap(), "files.releaseArtifact");
        }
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
    fn an_agent_writes_a_file_in_pieces_and_replaces_only_when_told() {
        let sent: Rc<RefCell<Vec<(String, Value)>>> = Default::default();
        let log = sent.clone();
        set_op_handler(move |op, p| {
            log.borrow_mut().push((op.to_owned(), p.clone()));
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": [{ "key": "old.txt.bak" }, { "key": "old.txt" }] }).to_string() }),
                "files.beginArtifact" => json!({ "writeSessionId": "W", "bytesWritten": 0 }),
                "files.commitArtifact" => json!({ "artifactId": "A" }),
                "http.requestAuthedArtifact" => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true }).to_string() }),
                _ => Value::Null,
            })
        });
        let upload = |params: Value| {
            sent.borrow_mut().clear();
            let mut all = json!({ "resourceId": "C1", "bucket": "site" });
            all.as_object_mut().unwrap().extend(params.as_object().unwrap().clone());
            upload_r2_file(&ctx(), all).map_err(|error| error.code.unwrap_or_default())
        };
        assert_eq!(upload(json!({ "key": "a/hello.html", "text": "hi" })).unwrap(), json!({ "key": "a/hello.html", "bytes": 2 }));
        let of = |op: &str| sent.borrow().iter().filter(|(name, _)| name == op).map(|(_, p)| p.clone()).collect::<Vec<_>>();
        assert_eq!((&of("files.appendArtifact")[0]["dataBase64"], &of("files.beginArtifact")[0]["contentDigest"]), (&json!("aGk="), &json!("8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4")));
        let put = &of("http.requestAuthedArtifact")[0];
        assert_eq!((&put["path"], &put["headers"]["Content-Type"], &put["artifactId"]), (&json!("accounts/acc/r2/buckets/site/objects/a/hello.html"), &json!("text/html; charset=utf-8"), &json!("A")));
        // More than one piece: each says where it goes.
        upload(json!({ "key": "big.bin", "text": "x".repeat(PIECE + 1) })).unwrap();
        assert_eq!(of("files.appendArtifact").iter().map(|p| p["offset"].as_u64().unwrap()).collect::<Vec<_>>(), [0, PIECE as u64]);
        assert_eq!(upload(json!({ "key": "old.txt", "text": "new" })).unwrap_err(), "already_there");
        assert!(of("files.beginArtifact").is_empty());
        upload(json!({ "key": "old.txt", "base64": "aGk=", "replace": true })).unwrap();
        for wrong in [json!({ "key": "a" }), json!({ "key": "a", "text": "x", "base64": "aGk=" }), json!({ "key": "a", "base64": "?" }), json!({ "key": "../a", "text": "x" }), json!({ "key": "a", "text": "" })] {
            assert!(upload(wrong.clone()).is_err(), "{wrong}");
        }
        assert_eq!(upload(json!({ "key": "a", "text": "x".repeat(LARGEST_WRITTEN + 1) })).unwrap_err(), "too_large");
    }
}
