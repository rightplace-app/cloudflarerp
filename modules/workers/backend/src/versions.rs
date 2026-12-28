//! Which version of a Worker answers now, the ones before it, and the way back to one.
use crate::cf::{acct_path, cf_api, enc, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const MOST: usize = 25;

/// `{live: [{versionId, number?, percentage, since, by, message?}], versions: [{id, number, created, by, source, message?, live}]}`,
/// the newest first. Two are live while a change is let in bit by bit.
pub fn list_worker_versions(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let base = acct_path(ctx, &resource_id, &format!("workers/scripts/{}", enc(&str_param(&params, "scriptName")?)))?;
    let deployments = cf_api(ctx, &resource_id, &Req::get(format!("{base}/deployments")))?;
    let versions = cf_api(ctx, &resource_id, &Req::get(format!("{base}/versions")).query("per_page", MOST))?;
    let versions = versions["items"].as_array().cloned().unwrap_or_default();
    // Cloudflare's first deployment is the one in effect.
    let now = &deployments["deployments"][0];
    let number_of = |id: &Value| versions.iter().find(|one| one["id"] == *id).map_or(Value::Null, |one| one["number"].clone());
    let live: Vec<Value> = now["versions"].as_array().into_iter().flatten().map(|one| json!({
        "versionId": one["version_id"], "number": number_of(&one["version_id"]), "percentage": one["percentage"],
        "since": now["created_on"], "by": now["author_email"], "message": now["annotations"]["workers/message"],
    })).collect();
    let list: Vec<Value> = versions.iter().map(|one| json!({
        "id": one["id"], "number": one["number"], "created": one["metadata"]["created_on"], "by": one["metadata"]["author_email"], "source": one["metadata"]["source"],
        "message": one["annotations"]["workers/message"], "why": one["annotations"]["workers/triggered_by"], "live": live.iter().any(|now| now["versionId"] == one["id"]),
    })).collect();
    Ok(json!({ "live": live, "versions": list }))
}

/// Lets an earlier version answer all requests again. What the Worker is connected to stays as it is now.
pub fn rollback_worker(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let (script, version) = (str_param(&params, "scriptName")?, str_param(&params, "versionId")?);
    let message = params["message"].as_str().filter(|text| !text.trim().is_empty()).unwrap_or("Rolled back from RightPlace");
    let path = acct_path(ctx, &resource_id, &format!("workers/scripts/{}/deployments", enc(&script)))?;
    let mut req = Req::new("POST", path).body(json!({ "strategy": "percentage", "versions": [{ "version_id": version, "percentage": 100 }], "annotations": { "workers/message": message.chars().take(100).collect::<String>() } }));
    // Cloudflare refuses a version whose secrets were changed since, until it is told that this is known.
    if params["evenIfSecretsChanged"] == true {
        req = req.query("force", "true");
    }
    let made = cf_api(ctx, &resource_id, &req)?;
    log_activity(ctx, &resource_id, &format!("Rolled Worker {script} back to version {version}"));
    Ok(json!({ "deploymentId": made["id"], "versionId": version, "since": made["created_on"] }))
}

/// Shows an earlier deployment of a Pages project to everybody again.
pub fn rollback_pages(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let (project, deployment) = (str_param(&params, "projectName")?, str_param(&params, "deploymentId")?);
    if !deployment.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(MethodError::invalid("deploymentId is an id of listPagesDeployments"));
    }
    let path = acct_path(ctx, &resource_id, &format!("pages/projects/{}/deployments/{deployment}/rollback", enc(&project)))?;
    let made = cf_api(ctx, &resource_id, &Req::new("POST", path).body(json!({})))?;
    log_activity(ctx, &resource_id, &format!("Rolled Pages project {project} back to deployment {deployment}"));
    Ok(json!({ "deploymentId": made["id"], "url": made["url"] }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    fn world() -> Rc<RefCell<Vec<(String, Value)>>> {
        let sent: Rc<RefCell<Vec<(String, Value)>>> = Default::default();
        let log = sent.clone();
        set_op_handler(move |op, p| Ok::<_, (String, String)>(match op {
            "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
            "http.requestAuthed" => {
                let path = p["path"].as_str().unwrap();
                if p["method"] == "POST" { log.borrow_mut().push((path.to_owned(), serde_json::from_str(p["body"].as_str().unwrap()).unwrap())); }
                let result = if p["method"] == "POST" { json!({ "id": "new", "created_on": "T3", "url": "https://x.pages.dev" }) }
                    else if path.contains("/versions") { json!({ "items": [{ "id": "v2", "number": 2, "metadata": { "created_on": "T2", "author_email": "a@x.test", "source": "wrangler" }, "annotations": { "workers/message": "Faster" } }, { "id": "v1", "number": 1, "metadata": { "created_on": "T1" } }] }) }
                    else { json!({ "deployments": [{ "id": "d2", "created_on": "T2", "versions": [{ "version_id": "v2", "percentage": 100 }] }, { "id": "d1", "versions": [{ "version_id": "v1", "percentage": 100 }] }] }) };
                json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() })
            }
            _ => Value::Null,
        }));
        sent
    }
    fn ctx() -> Ctx {
        Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) }
    }

    #[test]
    fn it_says_which_version_is_live() {
        world();
        let found = list_worker_versions(&ctx(), json!({ "resourceId": "C1", "scriptName": "api" })).unwrap();
        assert_eq!((&found["live"][0]["versionId"], &found["live"][0]["number"], &found["live"][0]["since"]), (&json!("v2"), &json!(2), &json!("T2")));
        assert_eq!((&found["versions"][0]["live"], &found["versions"][0]["message"], &found["versions"][1]["live"]), (&json!(true), &json!("Faster"), &json!(false)));
    }

    #[test]
    fn rolling_back_gives_the_whole_traffic_to_one_version() {
        let sent = world();
        rollback_worker(&ctx(), json!({ "resourceId": "C1", "scriptName": "api", "versionId": "v1" })).unwrap();
        rollback_worker(&ctx(), json!({ "resourceId": "C1", "scriptName": "api", "versionId": "v1", "message": "Bad day", "evenIfSecretsChanged": true })).unwrap();
        rollback_pages(&ctx(), json!({ "resourceId": "C1", "projectName": "site", "deploymentId": "d-1" })).unwrap();
        let sent = sent.borrow();
        assert_eq!(sent[0], ("accounts/acc/workers/scripts/api/deployments".into(), json!({ "strategy": "percentage", "versions": [{ "version_id": "v1", "percentage": 100 }], "annotations": { "workers/message": "Rolled back from RightPlace" } })));
        assert_eq!((sent[1].0.as_str(), &sent[1].1["annotations"]["workers/message"]), ("accounts/acc/workers/scripts/api/deployments?force=true", &json!("Bad day")));
        assert_eq!(sent[2].0, "accounts/acc/pages/projects/site/deployments/d-1/rollback");
        assert!(rollback_pages(&ctx(), json!({ "resourceId": "C1", "projectName": "site", "deploymentId": "../x" })).is_err());
    }
}
