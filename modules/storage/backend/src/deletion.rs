//! Deletes a whole bucket, database, namespace or Hyperdrive config (owner, 2026-12-28): only where the
//! person allowed it in the Applet's settings, and only by the name it has now.

use crate::cf::{acct_path, cf_api, enc, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

/// Core gives the Resource's settings to the main Applet only.
fn allowed(ctx: &Ctx, resource_id: &str) -> Result<(), MethodError> {
    let answer = ctx.op("methods.invoke", json!({ "name": "@rightplace/cloudflare-core.getDeletionSetting", "params": { "resourceId": resource_id } }))?;
    if answer["allowed"] == true {
        return Ok(());
    }
    Err(MethodError::new("Deleting buckets and databases is off for this Applet. Turn it on in this Applet's settings, under Deletion."))
}

/// `at`: where it is, without the id. `title`: the field with its name.
fn delete(ctx: &Ctx, params: &Value, kind: &str, at: &str, id: &str, title: &str) -> R {
    let resource_id = str_param(params, "resourceId")?;
    let id = str_param(params, id)?;
    let given = str_param(params, "name")?;
    allowed(ctx, &resource_id)?;
    let path = acct_path(ctx, &resource_id, &format!("{at}/{}", enc(&id)))?;
    let there = cf_api(ctx, &resource_id, &Req::get(path.clone()))?;
    let name = there[title].as_str().ok_or_else(|| MethodError::new(format!("The name of the {kind} could not be read. Nothing was deleted.")))?;
    if name != given {
        return Err(MethodError::new(format!("The {kind} is called {name}, not {given}. Nothing was deleted.")));
    }
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, &format!("Deleted {kind} {name}"));
    Ok(out)
}

pub fn delete_bucket(ctx: &Ctx, params: Value) -> R {
    delete(ctx, &params, "R2 bucket", "r2/buckets", "name", "name")
}

pub fn delete_d1_database(ctx: &Ctx, params: Value) -> R {
    delete(ctx, &params, "D1 database", "d1/database", "databaseId", "name")
}

pub fn delete_kv_namespace(ctx: &Ctx, params: Value) -> R {
    delete(ctx, &params, "KV namespace", "storage/kv/namespaces", "namespaceId", "title")
}

pub fn delete_hyperdrive_config(ctx: &Ctx, params: Value) -> R {
    delete(ctx, &params, "Hyperdrive config", "hyperdrive/configs", "configId", "name")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    fn run(setting: Value, name: &str) -> (Vec<Result<Value, String>>, Vec<String>) {
        let sent: Rc<RefCell<Vec<String>>> = Default::default();
        let log = sent.clone();
        set_op_handler(move |op, p| Ok(match op {
            "methods.invoke" => {
                assert_eq!((&p["name"], &p["params"]), (&json!("@rightplace/cloudflare-core.getDeletionSetting"), &json!({ "resourceId": "C1" })));
                setting.clone()
            }
            "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
            "eventEmit" => Value::Null,
            "http.requestAuthed" => {
                if p["method"] == "DELETE" { log.borrow_mut().push(p["path"].as_str().unwrap().to_owned()); }
                json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": { "name": "shop", "title": "shop" } }).to_string() })
            }
            other => panic!("unexpected {other}"),
        }));
        let ctx = Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) };
        let given = json!({ "resourceId": "C1", "name": name, "databaseId": "d1", "namespaceId": "n1", "configId": "h1" });
        let all: [fn(&Ctx, Value) -> R; 4] = [delete_bucket, delete_d1_database, delete_kv_namespace, delete_hyperdrive_config];
        let answers = all.iter().map(|one| one(&ctx, given.clone()).map_err(|error| error.message)).collect();
        let sent = sent.borrow().clone();
        (answers, sent)
    }

    #[test]
    fn nothing_goes_while_the_setting_is_off_or_the_name_is_another() {
        for setting in [json!({ "allowed": false }), json!({}), Value::Null] {
            let (answers, sent) = run(setting, "shop");
            assert!(answers.iter().all(|one| one.as_ref().is_err_and(|text| text.contains("is off"))), "{answers:?}");
            assert!(sent.is_empty());
        }
        let (answers, sent) = run(json!({ "allowed": true }), "Shop");
        assert!(answers.iter().all(|one| one.as_ref().is_err_and(|text| text.contains("is called shop, not Shop"))), "{answers:?}");
        assert!(sent.is_empty());
    }

    #[test]
    fn each_goes_by_its_name() {
        let (answers, sent) = run(json!({ "allowed": true }), "shop");
        assert!(answers.iter().all(Result::is_ok), "{answers:?}");
        assert_eq!(sent, ["accounts/acc/r2/buckets/shop", "accounts/acc/d1/database/d1", "accounts/acc/storage/kv/namespaces/n1", "accounts/acc/hyperdrive/configs/h1"]);
    }
}
