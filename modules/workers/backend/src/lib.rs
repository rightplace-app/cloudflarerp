//! `@rightplace/cloudflare-workers` methods in Rust (profile
//! `portable-wasm-v1`, desktop-design.md §21): Workers scripts (read and
//! secrets), Pages projects and deployments (read) and Queues.
//!
//! A port of `../src/methods/index.ts` over the Cloudflare helper of
//! `shared/cloudflare/lib/api.ts` (see `cf.rs`). Host access is
//! `http.requestAuthed`, `core.invoke` of `cmd_get_resource` (the
//! account id of the resource config) and `eventEmit`, with the params the
//! Node sidecar sent through `host-ctx.ts`.

mod cf;
mod facts;
mod versions;

use cf::{acct_path, cf_api, cf_api_all, enc, log_activity, str_param, Req, R};
use facts::{list_worker_addresses, list_worker_facts};
use versions::{list_worker_versions, rollback_pages, rollback_worker};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-workers";

rp_applet_guest::methods! {
    health => health,
    syncWorkers => sync_workers,
    listWorkers => list_workers,
    listWorkerAddresses => list_worker_addresses,
    listWorkerFacts => list_worker_facts,
    listWorkerVersions => list_worker_versions,
    rollbackWorker => rollback_worker,
    rollbackPages => rollback_pages,
    getWorker => get_worker,
    listWorkerSecrets => list_worker_secrets,
    putWorkerSecret => put_worker_secret,
    deleteWorkerSecret => delete_worker_secret,
    listPagesProjects => list_pages_projects,
    getPagesProject => get_pages_project,
    listPagesDeployments => list_pages_deployments,
    listQueues => list_queues,
    createQueue => create_queue,
    deleteQueue => delete_queue,
}

fn do_sync_workers(ctx: &Ctx, resource_id: &str) -> Result<usize, MethodError> {
    let path = acct_path(ctx, resource_id, "workers/scripts")?;
    let scripts = cf_api_all(ctx, resource_id, &Req::get(path))?;
    Ok(scripts.len())
}

/// `result ?? []`.
fn or_empty(value: Value) -> Value {
    if value.is_null() {
        json!([])
    } else {
        value
    }
}

fn health(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

fn sync_workers(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(json!({ "count": do_sync_workers(ctx, &resource_id)? }))
}

fn list_workers(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "workers/scripts")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path))?))
}

fn get_worker(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let script_name = str_param(&params, "scriptName")?;
    let path = acct_path(ctx, &resource_id, &format!("workers/scripts/{}/settings", enc(&script_name)))?;
    let settings = cf_api(ctx, &resource_id, &Req::get(path))?;
    Ok(json!({ "settings": settings }))
}

fn list_worker_secrets(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let script_name = str_param(&params, "scriptName")?;
    let path = acct_path(ctx, &resource_id, &format!("workers/scripts/{}/secrets", enc(&script_name)))?;
    Ok(or_empty(cf_api(ctx, &resource_id, &Req::get(path))?))
}

fn put_worker_secret(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let script_name = str_param(&params, "scriptName")?;
    let name = str_param(&params, "name")?;
    let text = str_param(&params, "text")?;
    let path = acct_path(ctx, &resource_id, &format!("workers/scripts/{}/secrets", enc(&script_name)))?;
    let out = cf_api(
        ctx,
        &resource_id,
        &Req::new("PUT", path).body(json!({ "name": name, "text": text, "type": "secret_text" })),
    )?;
    log_activity(ctx, &resource_id, &format!("Set Worker secret {name} on {script_name}"));
    Ok(out)
}

fn delete_worker_secret(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let script_name = str_param(&params, "scriptName")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(
        ctx,
        &resource_id,
        &format!("workers/scripts/{}/secrets/{}", enc(&script_name), enc(&name)),
    )?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, &format!("Deleted Worker secret {name} from {script_name}"));
    Ok(out)
}

fn list_pages_projects(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "pages/projects")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path).query("per_page", 10))?))
}

fn get_pages_project(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let project_name = str_param(&params, "projectName")?;
    let path = acct_path(ctx, &resource_id, &format!("pages/projects/{}", enc(&project_name)))?;
    cf_api(ctx, &resource_id, &Req::get(path))
}

fn list_pages_deployments(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let project_name = str_param(&params, "projectName")?;
    let path = acct_path(ctx, &resource_id, &format!("pages/projects/{}/deployments", enc(&project_name)))?;
    cf_api(ctx, &resource_id, &Req::get(path).query("per_page", 25))
}

fn list_queues(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "queues")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path).query("per_page", 100))?))
}

fn create_queue(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(ctx, &resource_id, "queues")?;
    let out = cf_api(ctx, &resource_id, &Req::new("POST", path).body(json!({ "queue_name": name })))?;
    log_activity(ctx, &resource_id, &format!("Created queue {name}"));
    Ok(out)
}

fn delete_queue(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let queue_id = str_param(&params, "queueId")?;
    let path = acct_path(ctx, &resource_id, &format!("queues/{queue_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted queue");
    Ok(out)
}


#[cfg(test)]
mod path_tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    #[test]
    fn an_id_cannot_name_something_else() {
        let asked: Rc<RefCell<Vec<String>>> = Default::default();
        let seen = asked.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    seen.borrow_mut().push(p["path"].as_str().unwrap().to_owned());
                    json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": {} }).to_string() })
                }
                _ => Value::Null,
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) };
        for id in ["../workers/scripts/live", "%2e%2e", "..", "q?force=true", "q#x", "a\\b"] {
            assert!(delete_queue(&ctx, json!({ "resourceId": "C1", "queueId": id })).is_err(), "{id}");
        }
        assert!(asked.borrow().is_empty());
        delete_queue(&ctx, json!({ "resourceId": "C1", "queueId": "0a1b" })).unwrap();
        assert_eq!(asked.borrow()[0], "accounts/acc/queues/0a1b");
    }

    #[test]
    fn pages_projects_are_read_ten_at_a_time() {
        let asked: Rc<RefCell<Vec<String>>> = Default::default();
        let seen = asked.clone();
        set_op_handler(move |op, p| {
            Ok::<_, (String, String)>(match op {
                "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
                "http.requestAuthed" => {
                    seen.borrow_mut().push(p["path"].as_str().unwrap().to_owned());
                    let body = json!({ "success": true, "result": [{ "name": "a" }], "result_info": { "total_pages": 2 } });
                    json!({ "status": 200, "ok": true, "headers": {}, "body": body.to_string() })
                }
                _ => Value::Null,
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("C1".into()) };
        let listed = list_pages_projects(&ctx, json!({ "resourceId": "C1" })).unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 2);
        assert_eq!(asked.borrow()[..], ["accounts/acc/pages/projects?per_page=10&page=1", "accounts/acc/pages/projects?per_page=10&page=2"]);
    }
}
