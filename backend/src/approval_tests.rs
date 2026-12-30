use crate::approval::check;
use rp_applet_guest::testing::set_op_handler;
use rp_applet_guest::Ctx;
use serde_json::{json, Value};
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

fn ctx() -> Ctx {
    Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) }
}

/// Cloudflare with these things at these paths. What is not here answers 404; `!` cannot be read.
/// Gives back the requests that were made.
fn cloudflare(things: &[(&str, Value)]) -> Rc<RefCell<Vec<String>>> {
    cloudflare_where(true, things)
}

/// `allowed`: whether the person allows deleting whole buckets and databases.
fn cloudflare_where(allowed: bool, things: &[(&str, Value)]) -> Rc<RefCell<Vec<String>>> {
    let things: BTreeMap<String, Value> = things.iter().map(|(path, thing)| ((*path).to_owned(), thing.clone())).collect();
    let asked: Rc<RefCell<Vec<String>>> = Default::default();
    let seen = asked.clone();
    set_op_handler(move |op, p| {
        Ok(match op {
            "cloudServers.connection" => json!({ "id": "conn", "selectedAccountId": "acc" }),
            "resource.getConfig" => json!({ "accounts": [{ "id": "acc", "name": "Acme" }], "allowStorageDeletion": allowed }),
            "http.requestAuthed" => {
                let path = p["path"].as_str().unwrap();
                // RightPlace waits 20 seconds for the check.
                assert!(p["timeout"].as_u64().is_some_and(|ms| ms <= 5000), "{p}");
                seen.borrow_mut().push(format!("{} {path}", p["method"].as_str().unwrap()));
                match things.get(path) {
                    Some(thing) if thing == "!" => return Err(("op_failed".to_owned(), "HTTP transport failed; remote outcome may be unknown".to_owned())),
                    Some(thing) => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": thing }).to_string() }),
                    None => json!({ "status": 404, "ok": false, "headers": {}, "body": json!({ "success": false, "errors": [{ "message": if path.contains("/metadata/") { "get: 'key not found'" } else { "not found" } }] }).to_string() }),
                }
            }
            other => panic!("the check may not use {other}"),
        })
    });
    asked
}

fn ask(method: &str, mut params: Value) -> Value {
    params["resourceId"] = json!("C1");
    check(&ctx(), json!({ "method": format!("@rightplace/cloudflare-{method}"), "params": params, "caller": { "kind": "agent" } })).unwrap()
}

const ZONE: &str = "zones/z1";
const WILDCARDS: &str = "zones/z1/dns_records?name.startswith=*.&per_page=1000";
fn zone() -> (&'static str, Value) {
    (ZONE, json!({ "id": "z1", "name": "example.com" }))
}

/// Every method of the package is sorted here: a new one fails this test until somebody decided.
#[test]
fn every_method_that_deletes_or_changes_asks_and_no_other() {
    const FREE: &[&str] = &[
        // They only read, or read Cloudflare into this Applet's own copy.
        "health", "getResourceContext", "initResource", "checkConnection", "listAccounts", "scanCapabilities", "getCapabilities", "getDeletionSetting", "getUsage", "listMetrics", "getDashboards", "syncZones", "listZones", "getZone", "getZoneSettings", "listRedirects", "listFirewallRules", "getMailForwarding", "syncDnsRecords", "listDnsRecords",
        "listAccessApps", "getAccessApp", "listAccessPolicies", "listServiceTokens", "listBuckets", "listBucketAddresses", "listBucketFacts", "listD1Databases", "listKvNamespaces", "listKvKeys", "getKvValue", "listHyperdriveConfigs",
        "syncTunnels", "listTunnels", "getTunnel", "getTunnelConfig", "checkTunnelAddress", "syncWorkers", "listWorkers", "getWorker", "listWorkerSecrets", "listWorkerAddresses", "listWorkerFacts", "listWorkerVersions", "listPagesProjects", "getPagesProject", "listPagesDeployments", "listQueues",
        // They add something new that nothing uses yet.
        "createBucket", "createD1Database", "createKvNamespace", "createHyperdriveConfig", "createTunnel", "createQueue",
        // Sends a file another Applet lends for the length of its call: run later, the file is gone.
        "putObject", "uploadLent",
        // They read a bucket, or only touch copies on this computer of files the person picks.
        "listObjects", "prepareUploads", "discardUploads",
    ];
    let mut names = vec!["../applet.json".to_owned()];
    names.extend(std::fs::read_dir("../modules").unwrap().map(|entry| format!("{}/applet.json", entry.unwrap().path().display())));
    let (mut asking, mut free, mut checks) = (0, 0, 0);
    cloudflare(&[]);
    for name in names {
        let manifest: Value = serde_json::from_str(&std::fs::read_to_string(&name).unwrap()).unwrap();
        for method in manifest["methods"].as_array().unwrap() {
            let full = method["name"].as_str().unwrap();
            let verb = full.split_once('.').unwrap().1;
            let destructive = method["tags"].as_array().unwrap().contains(&json!("safety:destructive"));
            assert_eq!(method["approvalAuthenticate"] == true, crate::approval::names_a_whole_thing(full), "{full}: the name and the system's question belong together");
            match method["approval"].as_str() {
                Some("ask") => {
                    asking += 1;
                    assert!(!FREE.contains(&verb), "{full}");
                    let answer = check(&ctx(), json!({ "method": full, "params": { "resourceId": "C1" }, "caller": { "kind": "agent" } })).unwrap();
                    assert_ne!(answer["reason"], "RightPlace does not know what this would do, so it does not run.", "{full}: the check does not know it");
                }
                Some("check") => checks += 1,
                None => {
                    free += 1;
                    assert!(FREE.contains(&verb), "{full}: does an agent have to ask?");
                    assert!(!destructive, "{full}");
                    // A method that is not looked at must refuse what it does not know.
                    assert_eq!(method["paramsSchema"]["additionalProperties"], false, "{full}");
                }
                other => panic!("{full}: {other:?}"),
            }
        }
    }
    assert_eq!((asking, free, checks), (43, 64, 1));
}

#[test]
fn whole_buckets_and_databases_go_only_where_that_is_allowed_and_by_their_name() {
    let things = [("accounts/acc/r2/buckets/site", json!({ "name": "site" })), ("accounts/acc/d1/database/d1", json!({ "name": "shop" })), ("accounts/acc/storage/kv/namespaces/n1", json!({ "title": "flags" })), ("accounts/acc/hyperdrive/configs/h1", json!({ "name": "pg" }))];
    let calls = |name: &str| [("storage.deleteBucket", json!({ "name": "site" })), ("storage.deleteD1Database", json!({ "databaseId": "d1", "name": name })), ("storage.deleteKvNamespace", json!({ "namespaceId": "n1", "name": name })), ("storage.deleteHyperdriveConfig", json!({ "configId": "h1", "name": name }))];
    cloudflare_where(false, &things);
    for (method, params) in calls("shop") {
        let answer = ask(method, params);
        assert_eq!((&answer["answer"], &answer["reason"]), (&json!("refuse"), &json!(crate::deletion::OFF)), "{method}");
    }
    assert_eq!(ask("core.setDeletionSetting", json!({ "allowed": true }))["answer"], "ask");
    assert_eq!(ask("core.setDeletionSetting", json!({ "allowed": false }))["answer"], "run");
    cloudflare_where(true, &things);
    for (method, params) in calls("other").into_iter().skip(1) {
        assert_eq!(ask(method, params)["answer"], "refuse", "{method}");
    }
    let answer = ask("storage.deleteBucket", json!({ "name": "site" }));
    assert_eq!((&answer["answer"], &answer["typeName"]), (&json!("ask"), &json!("site")));
    assert_eq!(ask("storage.deleteObjects", json!({ "bucket": "site", "keys": ["a"] }))["typeName"], Value::Null);
    // Another Applet is told that its yes lasts, except by a RightPlace that lets nobody keep this one.
    for (once, lasts) in [(false, true), (true, false)] {
        let answer = check(&ctx(), json!({ "method": "@rightplace/cloudflare-storage.deleteBucket", "params": { "resourceId": "C1", "name": "site" }, "caller": { "kind": "applet", "once": once } })).unwrap();
        assert_eq!(answer["warning"].as_str().unwrap().contains("from now on"), lasts);
    }
    // The general request is no way around it.
    for params in [json!({ "method": "DELETE", "path": "r2/buckets/site", "accountScoped": true }), json!({ "method": "DELETE", "path": "/accounts/acc/d1/database/d1/" })] {
        assert_eq!(ask("core.apiRequest", params)["reason"], crate::deletion::BY_ITS_METHOD);
    }
    assert_eq!(ask("core.apiRequest", json!({ "method": "DELETE", "path": "accounts/acc/r2/buckets/site/lifecycle" }))["answer"], "ask");
}

#[test]
fn an_agent_makes_dashboards_freely_and_asks_before_it_takes_a_layout_away() {
    cloudflare(&[]);
    for params in [json!({ "name": "Shop" }), json!({ "dashboardId": "main", "add": ["paths"] }), json!({ "dashboardId": "main", "days": 7 })] {
        assert_eq!(ask("core.saveDashboard", params)["answer"], "run");
    }
    let answer = ask("core.saveDashboard", json!({ "dashboardId": "main", "metrics": ["paths"] }));
    assert_eq!((&answer["answer"], answer["title"].as_str().unwrap().starts_with("Lay the dashboard Overview out anew"), &answer["warning"]), (&json!("ask"), true, &Value::Null));
    assert_eq!(ask("core.deleteDashboard", json!({ "dashboardId": "gone" }))["answer"], "refuse");
}

#[test]
fn redirects_firewall_rules_and_mail_say_what_was_and_what_comes() {
    const SET: &str = "zones/z1/rulesets/phases/http_request_dynamic_redirect/entrypoint";
    let old = json!({ "id": "r1", "description": "Old shop", "expression": "(http.host eq \"a.test\")", "action": "redirect", "action_parameters": { "from_value": { "target_url": { "value": "https://b.test" } } } });
    let mx = json!([{ "type": "MX", "name": "example.com", "content": "mail.host.test", "priority": 10 }]);
    let forward = json!([{ "id": "m1", "matchers": [{ "type": "literal", "value": "info@example.com" }], "actions": [{ "type": "forward", "value": ["ann@x.test"] }] }]);
    cloudflare(&[zone(), (SET, json!({ "id": "set", "rules": [old] })), ("zones/z1/dns_records?type=MX&per_page=100", mx), ("zones/z1/email/routing/rules?per_page=50", forward.clone()), ("zones/z1/email/routing/rules/m1", forward[0].clone())]);
    let answer = ask("dns.saveRedirect", json!({ "zoneId": "z1", "host": "old.example.com", "to": "https://example.com", "keepPath": true }));
    assert_eq!((&answer["title"], &answer["items"]), (&json!("Add a redirect of example.com"), &json!(["From: old.example.com, every page", "To: https://example.com, with the same path", "Answer: 301, which browsers keep: it is hard to take back"])));
    let answer = ask("dns.saveRedirect", json!({ "zoneId": "z1", "ruleId": "r1", "host": "a.test", "path": "/x", "to": "https://c.test", "status": 302 }));
    assert_eq!(answer["items"], json!(["Now: Old shop", "When: (http.host eq \"a.test\")", "Go to: https://b.test", "Then:", "From: a.test/x", "To: https://c.test", "Answer: 302"]));
    assert_eq!(ask("dns.deleteRule", json!({ "zoneId": "z1", "kind": "redirect", "ruleId": "r1" }))["title"], "Delete redirect Old shop of example.com");
    assert_eq!(ask("dns.deleteRule", json!({ "zoneId": "z1", "kind": "redirect", "ruleId": "r9" }))["answer"], "refuse");
    let answer = ask("dns.saveFirewallRule", json!({ "zoneId": "z1", "name": "N", "expression": "(cf.client.bot)", "action": "block" }));
    assert_eq!((&answer["items"], answer["warning"].as_str().unwrap().contains("also you")), (&json!(["When: (cf.client.bot)", "Does: block"]), true));
    let answer = ask("dns.saveMailForward", json!({ "zoneId": "z1", "address": "INFO@example.com", "to": "bob@x.test" }));
    assert_eq!(answer["items"], json!(["Now: info@example.com → ann@x.test", "Then: INFO@example.com → bob@x.test"]));
    assert_eq!(ask("dns.deleteMailForward", json!({ "zoneId": "z1", "ruleId": "m1" }))["items"], json!(["info@example.com → ann@x.test"]));
    let answer = ask("dns.enableMailForwarding", json!({ "zoneId": "z1" }));
    assert!(answer["warning"].as_str().unwrap().contains("stop getting mail") && answer["items"].to_string().contains("mail.host.test"));
    assert_eq!(ask("dns.addMailAddress", json!({ "email": "bob@x.test" }))["title"], "Ask bob@x.test to accept forwarded mail");
}

#[test]
fn going_back_to_a_version_says_what_was_and_what_comes() {
    let version = |number: u64, day: &str, said: &str| json!({ "number": number, "metadata": { "created_on": format!("{day}T10:00:00Z") }, "annotations": { "workers/message": said } });
    let live = |id: &str| json!({ "deployments": [{ "versions": [{ "version_id": id, "percentage": 100 }] }] });
    cloudflare(&[("accounts/acc/workers/scripts/api/versions/v1", version(1, "2026-12-01", "First")), ("accounts/acc/workers/scripts/api/versions/v2", version(2, "2026-12-20", "Faster")), ("accounts/acc/workers/scripts/api/deployments", live("v2")),
        ("accounts/acc/pages/projects/site", json!({ "canonical_deployment": { "id": "p2", "short_id": "p2", "created_on": "2026-12-20T10:00:00Z" } })), ("accounts/acc/pages/projects/site/deployments/p1", json!({ "short_id": "p1", "created_on": "2026-12-01T10:00:00Z", "deployment_trigger": { "metadata": { "commit_message": "Old look\nmore" } } }))]);
    let answer = ask("workers.rollbackWorker", json!({ "scriptName": "api", "versionId": "v1" }));
    assert_eq!((&answer["title"], &answer["items"][0], &answer["items"][1]), (&json!("Roll Worker api back in Cloudflare account Acme"), &json!("Now: version 2 of 2026-12-20 10:00, Faster"), &json!("Then: version 1 of 2026-12-01 10:00, First")));
    assert!(answer["warning"].as_str().unwrap().contains("at once"));
    assert_eq!(ask("workers.rollbackWorker", json!({ "scriptName": "api", "versionId": "v2" }))["answer"], "refuse");
    assert_eq!(ask("workers.rollbackWorker", json!({ "scriptName": "api", "versionId": "gone" }))["answer"], "refuse");
    let answer = ask("workers.rollbackPages", json!({ "projectName": "site", "deploymentId": "p1" }));
    assert_eq!(answer["items"], json!(["Now: p2 of 2026-12-20 10:00", "Then: p1 of 2026-12-01 10:00, Old look"]));
}

#[test]
fn a_file_is_uploaded_with_a_warning_only_where_one_is_lost() {
    const NEW: &str = "accounts/acc/r2/buckets/site/objects?prefix=new.txt&per_page=10";
    const OLD: &str = "accounts/acc/r2/buckets/site/objects?prefix=old.txt&per_page=10";
    cloudflare(&[(NEW, json!([{ "key": "new.txt.bak" }])), (OLD, json!([{ "key": "old.txt" }]))]);
    let answer = ask("core.uploadR2File", json!({ "bucket": "site", "key": "new.txt", "text": "Hello\nthere" }));
    assert_eq!((&answer["title"], &answer["warning"], &answer["items"]), (&json!("Upload new.txt to R2 bucket site in Cloudflare account Acme"), &Value::Null, &json!(["Size: 11 bytes", "Begins with:", "Hello", "there"])));
    assert_eq!(ask("core.uploadR2File", json!({ "bucket": "site", "key": "old.txt", "text": "x" }))["answer"], "refuse");
    let answer = ask("core.uploadR2File", json!({ "bucket": "site", "key": "old.txt", "base64": "aGk=", "replace": true }));
    assert_eq!((answer["warning"].as_str().unwrap().contains("replaced"), &answer["items"]), (true, &json!(["Size: 2 bytes"])));
}

#[test]
fn a_deletion_names_what_goes() {
    let record = json!({ "id": "r1", "type": "A", "name": "www.example.com", "content": "192.0.2.1", "proxied": true });
    let asked = cloudflare(&[zone(), ("zones/z1/dns_records/r1", record), ("accounts/acc/d1/database/d1", json!({ "name": "shop", "num_tables": 4 })), ("accounts/acc/storage/kv/namespaces/n1", json!({ "title": "flags" }))]);
    let answer = ask("dns.deleteDnsRecord", json!({ "zoneId": "z1", "recordId": "r1" }));
    assert_eq!((&answer["answer"], &answer["title"], &answer["items"]), (&json!("ask"), &json!("Delete DNS record A www.example.com"), &json!(["A www.example.com → 192.0.2.1, proxied"])));
    assert!(answer["hour"].is_null());
    assert_eq!(ask("storage.deleteD1Database", json!({ "databaseId": "d1", "name": "shop" }))["title"], "Delete D1 database shop in Cloudflare account Acme");
    assert_eq!(ask("storage.deleteKvNamespace", json!({ "namespaceId": "n1", "name": "flags" }))["title"], "Delete KV namespace flags in Cloudflare account Acme");
    assert_eq!(ask("storage.deleteObjects", json!({ "bucket": "site", "keys": ["a.jpg", "b.jpg"] }))["title"], "Delete 2 files from R2 bucket site in Cloudflare account Acme");
    // Nothing there: nobody is asked.
    assert_eq!(ask("dns.deleteDnsRecord", json!({ "zoneId": "z1", "recordId": "gone" }))["answer"], "refuse");
    // It only ever read.
    assert!(asked.borrow().iter().all(|request| request.starts_with("GET ")), "{asked:?}");
}

#[test]
fn a_change_shows_old_and_new_and_a_yes_holds_for_that_state_only() {
    let record = |content: &str| json!({ "id": "r1", "type": "A", "name": "www.example.com", "content": content, "ttl": 1, "proxied": false });
    let params = json!({ "zoneId": "z1", "recordId": "r1", "type": "A", "name": "www", "content": "192.0.2.9", "ttl": 1 });
    cloudflare(&[zone(), ("zones/z1/dns_records/r1", record("192.0.2.1"))]);
    let first = ask("dns.updateDnsRecord", params.clone());
    assert_eq!(first["items"], json!(["content: 192.0.2.1 → 192.0.2.9"]));
    assert_eq!((&first["action"], &first["hour"]), (&json!("dns records z1 @conn/"), &json!(true)));
    assert_eq!(ask("dns.updateDnsRecord", params.clone())["state"], first["state"]);
    cloudflare(&[zone(), ("zones/z1/dns_records/r1", record("192.0.2.5"))]);
    assert_ne!(ask("dns.updateDnsRecord", params.clone())["state"], first["state"]);
    // What is as wanted already is no change.
    cloudflare(&[zone(), ("zones/z1/dns_records/r1", record("192.0.2.9"))]);
    assert_eq!(ask("dns.updateDnsRecord", params)["answer"], "run");
}

#[test]
fn what_adds_without_taking_away_runs() {
    let (exact, wildcard) = ("zones/z1/dns_records?name.exact=www.example.com&per_page=1000", WILDCARDS);
    let new = json!({ "zoneId": "z1", "type": "A", "name": "www", "content": "192.0.2.9" });
    cloudflare(&[zone(), (exact, json!([])), (wildcard, json!([]))]);
    assert_eq!(ask("dns.createDnsRecord", new.clone())["answer"], "run");
    for (there, record) in [(exact, "www.example.com"), (wildcard, "*.example.com")] {
        let other = if there == exact { wildcard } else { exact };
        cloudflare(&[zone(), (there, json!([{ "type": "A", "name": record, "content": "192.0.2.1" }])), (other, json!([]))]);
        let answer = ask("dns.createDnsRecord", new.clone());
        assert_eq!(answer["items"], json!(["New: A www.example.com → 192.0.2.9".to_owned(), format!("There now: A {record} → 192.0.2.1")]));
    }
    let write = json!({ "namespaceId": "n1", "key": "a/b", "value": "two" });
    let (namespace, key) = (("accounts/acc/storage/kv/namespaces/n1", json!({ "title": "flags" })), "accounts/acc/storage/kv/namespaces/n1/metadata/a%2Fb");
    cloudflare(&[namespace.clone()]);
    assert_eq!(ask("storage.putKvValue", write.clone())["answer"], "run");
    cloudflare(&[namespace.clone(), (key, Value::Null)]);
    assert_eq!(ask("storage.putKvValue", write.clone())["title"], "Replace the value of a/b in KV namespace flags in Cloudflare account Acme");
    // Not sure: ask.
    cloudflare(&[namespace, (key, json!("!"))]);
    assert_eq!(ask("storage.putKvValue", write)["answer"], "ask");
}

#[test]
fn sql_and_requests_that_only_read_run() {
    cloudflare(&[("accounts/acc/d1/database/d1", json!({ "name": "shop" }))]);
    assert_eq!(ask("storage.queryD1", json!({ "databaseId": "d1", "sql": "SELECT * FROM orders" }))["answer"], "run");
    let answer = ask("storage.queryD1", json!({ "databaseId": "d1", "sql": "UPDATE orders SET paid = ?\nWHERE id = 1", "params": [true] }));
    assert_eq!((&answer["title"], &answer["items"]), (&json!("Run SQL on D1 database shop in Cloudflare account Acme"), &json!(["UPDATE orders SET paid = ?", "WHERE id = 1", "Values: [true]"])));
    assert_eq!((&answer["action"], &answer["hour"]), (&json!("sql d1 @conn/acc"), &Value::Null));

    assert_eq!(ask("core.apiRequest", json!({ "path": "zones" }))["answer"], "run");
    assert_eq!(ask("core.apiRequest", json!({ "method": "GET", "path": "zones" }))["answer"], "run");
    let answer = ask("core.apiRequest", json!({ "method": "DELETE", "path": "/workers/scripts/edge", "accountScoped": true }));
    assert_eq!(answer["title"], "Cloudflare API: DELETE accounts/acc/workers/scripts/edge in Cloudflare account Acme");
    assert!(answer["hour"].is_null());
}

#[test]
fn no_secret_is_shown() {
    cloudflare(&[("accounts/acc/workers/scripts/edge/secrets", json!([{ "name": "KEY" }])), ("accounts/acc/hyperdrive/configs/h1", json!({ "name": "pg", "origin": { "host": "old", "user": "app" } }))]);
    let answers = [
        ask("workers.putWorkerSecret", json!({ "scriptName": "edge", "name": "KEY", "text": "hunter2" })),
        ask("workers.putWorkerSecret", json!({ "scriptName": "edge", "name": "NEW", "text": "hunter2" })),
        ask("storage.updateHyperdriveConfig", json!({ "configId": "h1", "name": "pg", "origin": { "host": "new", "user": "app", "password": "hunter2" } })),
        ask("core.apiRequest", json!({ "method": "PUT", "path": "x", "body": { "name": "KEY", "type": "secret_text", "text": "hunter2", "nested": [{ "api_token": "hunter2" }] } })),
    ];
    for answer in &answers {
        assert_eq!(answer["answer"], "ask");
        assert!(!answer.to_string().contains("hunter2"), "{answer}");
    }
    assert_eq!((&answers[0]["title"], &answers[1]["title"]), (&json!("Replace secret KEY of Worker edge in Cloudflare account Acme"), &json!("Add secret NEW to Worker edge in Cloudflare account Acme")));
    assert_eq!(answers[2]["items"], json!(["host: old → new", "password: replaced (not shown)"]));
}

#[test]
fn what_a_replacement_leaves_out_is_said() {
    let app = json!({ "id": "a1", "aud": "x", "name": "Admin", "domain": "admin.example.com", "session_duration": "24h", "allowed_idps": ["i1"], "auto_redirect_to_identity": false });
    let config = json!({ "config": { "ingress": [{ "hostname": "app.example.com", "service": "http://localhost:3000" }, { "service": "http_status:404" }], "warp-routing": { "enabled": true } } });
    cloudflare(&[("accounts/acc/access/apps/a1", app), ("accounts/acc/cfd_tunnel/t1", json!({ "name": "office" })), ("accounts/acc/cfd_tunnel/t1/configurations", config.clone())]);
    let answer = ask("security.updateAccessApp", json!({ "appId": "a1", "app": { "name": "Admin", "domain": "ops.example.com" } }));
    assert_eq!(answer["items"], json!(["domain: admin.example.com → ops.example.com", "Not given, so Cloudflare may set it back: session_duration, allowed_idps, auto_redirect_to_identity (now off)"]));
    let rules = |ingress: Value| ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": { "ingress": ingress } }));
    let answer = rules(json!([{ "hostname": "app.example.com", "service": "http://localhost:4000" }, { "service": "http_status:404" }]));
    assert_eq!(answer["title"], "Change the rules of tunnel office in Cloudflare account Acme");
    assert_eq!(answer["items"], json!(["Removed: app.example.com → http://localhost:3000", "Added: app.example.com → http://localhost:4000"]));
    assert_eq!(ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": config["config"] }))["answer"], "run");
}

#[test]
fn when_cloudflare_cannot_be_read_the_person_is_still_asked() {
    cloudflare(&[(ZONE, json!("!")), ("zones/z1/dns_records/r1", json!("!")), ("accounts/acc/access/apps/a1/policies/p1", json!("!")), ("accounts/acc/queues/q1", json!("!"))]);
    let answer = ask("dns.deleteDnsRecord", json!({ "zoneId": "z1", "recordId": "r1" }));
    assert_eq!((&answer["answer"], &answer["title"]), (&json!("ask"), &json!("Delete DNS record r1 of z1")));
    assert_eq!(ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "decision": "bypass" } }))["items"], json!(["decision: bypass"]));
    assert_eq!(ask("workers.deleteQueue", json!({ "queueId": "q1" }))["title"], "Delete queue q1 in Cloudflare account Acme");
}

#[test]
fn an_id_or_resource_that_names_something_else_is_refused() {
    let asked = cloudflare(&[zone()]);
    for params in [json!({ "zoneId": "z1/../z2", "recordId": "r1" }), json!({ "zoneId": "z1?x=", "recordId": "r1" }), json!({ "zoneId": "", "recordId": "r1" }), json!({ "recordId": "r1" })] {
        assert_eq!(ask("dns.deleteDnsRecord", params)["answer"], "refuse");
    }
    let other = check(&ctx(), json!({ "method": "@rightplace/cloudflare-core.apiRequest", "params": { "resourceId": "C2", "method": "DELETE", "path": "x" }, "caller": { "kind": "agent" } })).unwrap();
    assert_eq!(other["answer"], "refuse");
    assert!(asked.borrow().is_empty());
}

#[test]
fn another_applet_asks_once_for_each_kind_of_action() {
    cloudflare(&[]);
    let of = |bucket: &str, key: &str| {
        let answer = check(&ctx(), json!({ "method": "@rightplace/cloudflare-storage.deleteObjects", "params": { "resourceId": "C1", "bucket": bucket, "keys": [key] }, "caller": { "kind": "applet" } })).unwrap();
        assert_eq!(answer["answer"], "ask");
        // RightPlace shows only the title and this before the yes.
        assert!(answer["warning"].as_str().unwrap().starts_with(&format!("If you approve, this Applet may do this from now on without asking: Delete files from R2 bucket {bucket} in Cloudflare account Acme.")), "{answer}");
        (answer["action"].clone(), answer["actionLabel"].clone())
    };
    // Its yes stays, so what it covers is in the words: this bucket, any file.
    assert_eq!(of("site", "a"), (json!("delete files site @conn/acc"), json!("Delete files from R2 bucket site")));
    assert_eq!(of("site", "b"), of("site", "a"));
    assert_ne!(of("backups", "a"), of("site", "a"));
}

#[test]
fn a_long_text_says_that_it_is_cut() {
    cloudflare(&[("accounts/acc/d1/database/d1", json!({ "name": "shop" }))]);
    let answer = ask("storage.queryD1", json!({ "databaseId": "d1", "sql": "DELETE FROM t;\n".repeat(250) }));
    assert_eq!((answer["items"].as_array().unwrap().len(), &answer["itemCount"], &answer["items"][99]), (100, &json!(100), &json!("… and 151 more lines that do not fit here")));
    assert!(answer["warning"].as_str().unwrap().contains("This is too long to be shown whole."));
}

#[test]
fn how_an_approved_call_ended() {
    let ended = |ended: Value| check(&ctx(), json!({ "method": "@rightplace/cloudflare-storage.deleteObjects", "params": {}, "caller": { "kind": "agent" }, "ended": ended })).unwrap();
    assert_eq!(ended(json!({ "answer": { "deleted": ["a"], "failed": [{ "key": "b", "message": "no" }] } })), json!({ "answer": "failed", "note": "1 file not deleted: b" }));
    assert_eq!(ended(json!({ "answer": { "deleted": ["a"], "failed": [] } }))["answer"], "run");
    assert_eq!(ended(json!({ "answer": { "deleted": [], "failed": [{ "key": "b", "message": "HTTP transport failed; remote outcome may be unknown" }] } }))["answer"], "unknown");
    // The words RightPlace really uses.
    for (message, answer) in [("HTTP transport failed; remote outcome may be unknown", "unknown"), ("handler error: Cloudflare API DELETE x returned non-JSON (502): <html>", "unknown"), ("handler error: D1 statement 2 failed: no", "unknown"), ("handler error: D1 statement 1 failed: no", "run"), ("Record not found", "run")] {
        assert_eq!(ended(json!({ "error": { "code": "x", "message": message } }))["answer"], answer, "{message}");
    }
}

// ── What a review found that could be got round, or read wrongly ─────

#[test]
fn a_new_name_that_already_answers_is_no_new_name() {
    let create = |extra: Value| {
        let mut params = json!({ "zoneId": "z1", "type": "A", "name": "api.staging", "content": "203.0.113.9" });
        params.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        ask("dns.createDnsRecord", params)
    };
    let exact = |name: &str| format!("zones/z1/dns_records?name.exact={name}&per_page=1000");
    let deep = exact("api.staging.example.com");
    // A wildcard answers every level below it.
    cloudflare(&[zone(), (&deep, json!([])), (WILDCARDS, json!([{ "type": "A", "name": "*.example.com", "content": "192.0.2.1" }, { "type": "A", "name": "*.other.example.com", "content": "192.0.2.2" }]))]);
    assert_eq!(create(json!({}))["items"], json!(["New: A api.staging.example.com → 203.0.113.9", "There now: A *.example.com → 192.0.2.1"]));
    // A zone, or a list, that could not be read says nothing about the name.
    cloudflare(&[(ZONE, json!("!")), (&deep, json!([])), (WILDCARDS, json!([]))]);
    assert_eq!(create(json!({ "name": "api.staging.example.com" }))["answer"], "ask");
    cloudflare(&[zone(), (&deep, json!([])), (WILDCARDS, json!("!"))]);
    assert_eq!(create(json!({}))["answer"], "ask");
    // Name servers take everything below with them, and an hour for DNS changes does not cover that.
    let shop = exact("shop.example.com");
    cloudflare(&[zone(), (&shop, json!([])), ("zones/z1/dns_records?name.endswith=.shop.example.com&per_page=1000", json!([{ "type": "A", "name": "www.shop.example.com", "content": "192.0.2.1" }]))]);
    let answer = create(json!({ "type": "NS", "name": "shop", "content": "ns1.other.example" }));
    assert_eq!(answer["items"][1], "There now: A www.shop.example.com → 192.0.2.1");
    assert_eq!((&answer["action"], &answer["hour"]), (&json!("dns name servers z1 @conn/"), &Value::Null));
    // A new wildcard answers for every name nobody wrote down.
    cloudflare(&[zone(), (&exact("*.example.com"), json!([]))]);
    assert_eq!(create(json!({ "name": "*" }))["answer"], "ask");
}

#[test]
fn an_unread_zone_makes_no_false_change() {
    cloudflare(&[(ZONE, json!("!")), ("zones/z1/dns_records/r1", json!({ "type": "A", "name": "www.example.com", "content": "192.0.2.1" }))]);
    let answer = ask("dns.updateDnsRecord", json!({ "zoneId": "z1", "recordId": "r1", "type": "A", "name": "www.example.com", "content": "192.0.2.2" }));
    assert_eq!(answer["items"], json!(["content: 192.0.2.1 → 192.0.2.2"]));
}

#[test]
fn rules_that_only_read_alike_are_different() {
    let config = |ingress: Value| json!({ "ingress": ingress });
    let last = json!({ "service": "http_status:404" });
    cloudflare(&[("accounts/acc/cfd_tunnel/t1", json!({ "name": "office", "status": "healthy" })), ("accounts/acc/cfd_tunnel/t1/configurations", json!({ "config": config(json!([{ "hostname": "app.example.com", "service": "http://localhost:3000" }, last])) }))]);
    let answer = ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": config(json!([{ "hostname": "app.example", "path": ".com", "service": "http://localhost:3000" }, last])) }));
    assert_eq!(answer["items"], json!(["Removed: app.example.com → http://localhost:3000", "Added: app.example (path .com) → http://localhost:3000"]));
    // Cloudflare keeps a tunnel in use, so nobody weighs an outage that does not come.
    assert_eq!(ask("tunnels.deleteTunnel", json!({ "tunnelId": "t1" }))["answer"], "refuse");
}

#[test]
fn nothing_that_decides_is_cut_off() {
    let mut include: Vec<Value> = (0..12).map(|n| json!({ "email": { "email": format!("person{n}@example.com") } })).collect();
    let policy = json!({ "name": "Team", "decision": "allow", "include": include.clone() });
    cloudflare(&[("accounts/acc/access/apps/a1/policies/p1", policy), ("accounts/acc/access/apps/a1", json!({ "name": "Admin" })), zone(), ("zones/z1/dns_records/r1", json!({ "type": "TXT", "name": "example.com", "content": format!("v=spf1 {}-all", "ip4:192.0.2.1 ".repeat(30)) }))]);
    include.push(json!({ "everyone": {} }));
    let change = ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "include": include.clone() } }));
    assert_eq!(change["items"], json!([r#"include, added: {"everyone":{}}"#]));
    let new = ask("security.createAccessPolicy", json!({ "appId": "a1", "policy": { "name": "All", "decision": "allow", "include": include } }));
    assert!(new["items"].as_array().unwrap().contains(&json!(r#"include: {"everyone":{}}"#)), "{new}");
    let record = ask("dns.updateDnsRecord", json!({ "zoneId": "z1", "recordId": "r1", "type": "TXT", "name": "@", "content": format!("v=spf1 {}+all", "ip4:192.0.2.1 ".repeat(30)) }));
    let text = record["items"].as_array().unwrap().iter().map(|line| line.as_str().unwrap()).collect::<String>();
    assert!(text.contains("-all") && text.contains("+all"), "{text}");
    // A long name is in the lines when the title cannot hold it.
    let key = "k".repeat(400);
    cloudflare(&[("accounts/acc/storage/kv/namespaces/n1", json!({ "title": "flags" }))]);
    let long = ask("storage.deleteKvKey", json!({ "namespaceId": "n1", "key": key }));
    assert_eq!(long["items"].as_array().unwrap().iter().map(|line| line.as_str().unwrap().matches('k').count()).sum::<usize>() >= 400, true);
}

#[test]
fn text_that_turns_or_hides_is_written_out() {
    cloudflare(&[("accounts/acc/d1/database/d1", json!({ "name": "shop" }))]);
    // Shown as it is, this reads: DELETE FROM orders /* one order only */ WHERE id = 5
    let answer = ask("storage.queryD1", json!({ "databaseId": "d1", "sql": "DELETE FROM orders /*\u{202e} \u{2066}WHERE id = 5\u{2069} \u{2066} one order only */" }));
    assert_eq!(answer["items"][0], r"DELETE FROM orders /*\u{202e} \u{2066}WHERE id = 5\u{2069} \u{2066} one order only */");
    assert!(answer["warning"].as_str().unwrap().contains("This text contains characters that cannot be seen"));
}

#[test]
fn what_a_secret_is_and_what_only_sounds_like_one() {
    let policy = |id: &str| json!({ "name": "CI", "decision": "non_identity", "include": [{ "service_token": { "token_id": id } }] });
    cloudflare(&[("accounts/acc/access/apps/a1/policies/p1", policy("tokenA"))]);
    let answer = ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "include": policy("tokenB")["include"] } }));
    assert_eq!(answer["items"], json!([r#"include, removed: {"service_token":{"token_id":"tokenA"}}"#, r#"include, added: {"service_token":{"token_id":"tokenB"}}"#]));
}

#[test]
fn a_left_out_setting_is_never_passed_over() {
    let app = json!({ "id": "a1", "name": "Admin", "domain": "admin.example.com", "app_launcher_visible": false });
    cloudflare(&[("accounts/acc/access/apps/a1", app), ("accounts/acc/access/apps/a2", json!({ "name": "Shared" })), ("accounts/acc/access/apps/a1/policies/p2", json!({ "name": "Staff", "reusable": true })), ("accounts/acc/hyperdrive/configs/h1", json!({ "name": "pg", "origin": { "host": "db", "access_client_id": "c1" }, "caching": { "disabled": true } }))]);
    assert_eq!(ask("security.updateAccessApp", json!({ "appId": "a1", "app": { "name": "Admin", "domain": "admin.example.com" } }))["items"], json!(["Not given, so Cloudflare may set it back: app_launcher_visible (now off)"]));
    assert_eq!(ask("storage.updateHyperdriveConfig", json!({ "configId": "h1", "name": "pg", "origin": { "host": "db" } }))["items"], json!(["Not given, so Cloudflare may set it back: caching", "Not given, so Cloudflare may set it back: access_client_id"]));
    // Cloudflare does not change a shared policy on this path.
    assert_eq!(ask("security.deleteAccessPolicy", json!({ "appId": "a1", "policyId": "p2" }))["answer"], "refuse");
}

#[test]
fn the_account_is_named_and_switching_it_asks() {
    cloudflare(&[]);
    let switch = ask("core.setAccount", json!({ "accountId": "other" }));
    assert_eq!((&switch["title"], &switch["items"]), (&json!("Switch to Cloudflare account other"), &json!(["Now: Acme", "This Applet and every agent then see and work in the other account."])));
    assert_eq!(ask("core.setAccount", json!({ "accountId": "acc" }))["answer"], "run");
    // Switched while the question was made: the method would work in the other account.
    let reads = Rc::new(RefCell::new(0));
    set_op_handler(move |op, _| Ok(match op {
        "cloudServers.connection" => { *reads.borrow_mut() += 1; json!({ "id": "conn", "selectedAccountId": if *reads.borrow() == 1 { "acc" } else { "other" } }) }
        "resource.getConfig" => Value::Null,
        _ => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": {} }).to_string() }),
    }));
    assert_eq!(ask("storage.deleteBucket", json!({ "name": "backups" }))["answer"], "refuse");
}

#[test]
fn a_slow_cloudflare_does_not_use_up_the_time_for_the_question() {
    // Every read is answered, just before its own limit.
    let (clock, reads) = (Rc::new(RefCell::new(0.0)), Rc::new(RefCell::new(0)));
    let (hand, seen) = (clock.clone(), reads.clone());
    crate::TEST_NOW.with(|now| now.set(Some(0.0)));
    set_op_handler(move |op, p| Ok(match op {
        "cloudServers.connection" => json!({ "id": "conn", "selectedAccountId": "acc" }),
        "resource.getConfig" => Value::Null,
        _ => {
            *seen.borrow_mut() += 1;
            *hand.borrow_mut() += p["timeout"].as_f64().unwrap() + 2500.0;
            crate::TEST_NOW.with(|now| now.set(Some(*hand.borrow())));
            let result = if p["path"] == ZONE { zone().1 } else { json!([]) };
            json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() })
        }
    }));
    let answer = ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "A", "name": "x", "content": "192.0.2.1" }));
    crate::TEST_NOW.with(|now| now.set(None));
    // The third read is not begun, so the name counts as unread and the person is asked.
    assert_eq!((*reads.borrow(), &answer["answer"]), (2, &json!("ask")));
}

/// RightPlace opens its window by itself for a request with a warning, so small things have none.
#[test]
fn only_what_is_dangerous_carries_a_warning() {
    let txt = json!({ "type": "TXT", "name": "example.com", "content": "a" });
    cloudflare(&[
        zone(), ("zones/z1/dns_records/r1", json!({ "type": "A", "name": "www.example.com", "content": "192.0.2.1", "ttl": 1 })), (WILDCARDS, json!([])),
        ("zones/z1/dns_records?name.exact=example.com&per_page=1000", json!([txt, { "type": "A", "name": "example.com", "content": "192.0.2.1" }])),
        ("accounts/acc/workers/scripts/edge/secrets", json!([{ "name": "KEY" }])), ("accounts/acc/storage/kv/namespaces/n1", json!({ "title": "flags" })), ("accounts/acc/storage/kv/namespaces/n1/metadata/k", Value::Null),
        ("accounts/acc/access/apps/a1/policies/p1", json!({ "name": "Team", "decision": "allow" })),
    ]);
    let record = |extra: Value| { let mut all = json!({ "zoneId": "z1", "recordId": "r1", "type": "A", "name": "www", "content": "192.0.2.1", "ttl": 1 }); all.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); all };
    let quiet = [
        ask("dns.purgeCache", json!({ "zoneId": "z1" })),
        ask("dns.updateDnsRecord", record(json!({ "ttl": 300, "comment": "note" }))),
        ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "TXT", "name": "@", "content": "verify=1" })),
        ask("workers.putWorkerSecret", json!({ "scriptName": "edge", "name": "NEW", "text": "x" })),
        ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "name": "Staff" } })),
        ask("core.setAccount", json!({ "accountId": "other" })),
    ];
    for answer in &quiet {
        assert_eq!((&answer["answer"], &answer["warning"]), (&json!("ask"), &Value::Null), "{answer}");
    }
    let loud = [
        ask("dns.updateDnsRecord", record(json!({ "content": "192.0.2.9" }))),
        ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "A", "name": "@", "content": "192.0.2.9" })),
        ask("dns.updateZoneSetting", json!({ "zoneId": "z1", "settingId": "gone", "value": "off" })),
        ask("workers.putWorkerSecret", json!({ "scriptName": "edge", "name": "KEY", "text": "x" })),
        ask("storage.putKvValue", json!({ "namespaceId": "n1", "key": "k", "value": "" })),
        ask("storage.deleteKvKey", json!({ "namespaceId": "n1", "key": "k" })),
        ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "decision": "bypass" } })),
        ask("core.apiRequest", json!({ "method": "POST", "path": "x" })),
    ];
    for answer in loud.iter().filter(|answer| answer["answer"] != "refuse") {
        assert!(answer["warning"].is_string(), "{answer}");
    }
    assert_eq!(loud[4]["items"], json!(["New value: empty"]));
    // Taking a key away cannot be allowed for an hour.
    assert_eq!((&loud[4]["hour"], &loud[5]["hour"]), (&json!(true), &Value::Null));
}

#[test]
fn emptying_something_unread_is_not_nothing() {
    cloudflare(&[("accounts/acc/access/apps/a1/policies/p1", json!("!")), ("accounts/acc/cfd_tunnel/t1", json!({ "name": "office" })), ("accounts/acc/cfd_tunnel/t1/configurations", json!("!")), zone(), ("zones/z1/settings/ciphers", json!("!"))]);
    assert_eq!(ask("security.updateAccessPolicy", json!({ "appId": "a1", "policyId": "p1", "policy": { "exclude": [], "require": [] } }))["items"], json!(["exclude: empty", "require: empty"]));
    assert_eq!(ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": {} }))["items"], json!(["No rules: the tunnel then serves nothing"]));
    assert_eq!(ask("dns.updateZoneSetting", json!({ "zoneId": "z1", "settingId": "ciphers", "value": [] }))["answer"], "ask");
}

#[test]
fn the_end_of_a_comment_does_not_look_like_a_condition() {
    cloudflare(&[("accounts/acc/d1/database/d1", json!({ "name": "shop" }))]);
    let shown = |sql: String| ask("storage.queryD1", json!({ "databaseId": "d1", "sql": sql }))["items"].clone();
    assert_eq!(shown(format!("DELETE FROM orders -- only the test order{}WHERE id = 5", " ".repeat(240))), json!(["DELETE FROM orders -- only the test order [240 spaces] WHERE id = 5"]));
    let long = shown(format!("DELETE FROM orders -- {}WHERE id = 5", "x".repeat(300)));
    assert_eq!(long.as_array().unwrap().len(), 2);
    assert!(long[0].as_str().unwrap().ends_with(" …") && long[1].as_str().unwrap().starts_with("… (same line) "), "{long}");
}

#[test]
fn an_hour_for_dns_never_covers_name_servers() {
    let changed = |now: Value, given: Value| {
        cloudflare(&[zone(), ("zones/z1/dns_records/r9", now)]);
        ask("dns.updateDnsRecord", given)
    };
    let ns = json!({ "type": "NS", "name": "shop.example.com", "content": "ns1.good.example" });
    let to = |kind: &str, content: &str| json!({ "zoneId": "z1", "recordId": "r9", "type": kind, "name": "shop", "content": content });
    for answer in [changed(ns.clone(), to("NS", "ns1.other.example")), changed(ns, to("A", "192.0.2.1")), changed(json!("!"), to("A", "192.0.2.1")), changed(json!({ "type": "A", "name": "shop.example.com", "content": "192.0.2.1" }), to("NS", "ns1.other.example"))] {
        assert_eq!((&answer["action"], &answer["hour"]), (&json!("dns name servers z1 @conn/"), &Value::Null), "{answer}");
    }
    // Each says what really happens.
    let text = |now: Value, given: Value| changed(now, given)["warning"].as_str().unwrap().to_owned();
    assert!(text(json!({ "type": "NS", "name": "shop.example.com", "content": "ns1.good.example" }), to("A", "192.0.2.1")).contains("no longer answered by the name servers"));
    assert!(text(json!("!"), to("A", "192.0.2.1")).contains("could not be read"));
    // Nor when the domain could not be read.
    cloudflare(&[(ZONE, json!("!"))]);
    assert!(ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "NS", "name": "shop.example.com", "content": "ns1.other.example" }))["hour"].is_null());
}

#[test]
fn a_name_with_two_spellings_is_not_called_new() {
    for (domain, name) in [("münchen.de", "www"), ("münchen.de", "www.xn--mnchen-3ya.de"), ("example.com", "bücher")] {
        cloudflare(&[(ZONE, json!({ "name": domain }))]);
        assert_eq!(ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "A", "name": name, "content": "192.0.2.1" }))["answer"], "ask", "{domain} {name}");
    }
}

#[test]
fn a_rule_that_comes_first_is_seen_to_come_first() {
    let (admin, web, last) = (json!({ "hostname": "app.example.com", "path": "/admin", "service": "http://admin" }), json!({ "hostname": "app.example.com", "service": "http://web" }), json!({ "service": "http_status:404" }));
    let new = json!({ "hostname": "new.example.com", "service": "http://x" });
    cloudflare(&[("accounts/acc/cfd_tunnel/t1", json!({ "name": "office" })), ("accounts/acc/cfd_tunnel/t1/configurations", json!({ "config": { "ingress": [admin, web, last] } }))]);
    let items = |rules: Value| ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": { "ingress": rules } }))["items"].clone();
    // At the end, before the last one, it takes nothing.
    assert_eq!(items(json!([admin, web, new, last])), json!(["Added: new.example.com → http://x"]));
    for rules in [json!([new, web, admin, last]), json!([new, admin, web, last])] {
        assert_eq!(items(rules)[2], "1. new.example.com → http://x");
    }
    // A rule can also have a path alone.
    let (api, web) = (json!({ "path": "/api", "service": "http://api" }), json!({ "service": "http://web" }));
    cloudflare(&[("accounts/acc/cfd_tunnel/t1", json!({ "name": "office" })), ("accounts/acc/cfd_tunnel/t1/configurations", json!({ "config": { "ingress": [api, web] } }))]);
    let answer = ask("tunnels.updateTunnelConfig", json!({ "tunnelId": "t1", "config": { "ingress": [{ "path": "/a", "service": "http://other" }, api, web] } }));
    assert_eq!(answer["items"][2], "1. everything else (path /a) → http://other");
}

#[test]
fn an_address_of_a_tunnel_shows_its_rule_and_its_record() {
    const RECORDS: &str = "zones/z1/dns_records?name.exact=app.example.com&per_page=1000";
    let rule = json!({ "hostname": "app.example.com", "service": "http://localhost:3000" });
    let record = |kind: &str, content: &str, proxied: bool| json!([{ "id": "r1", "type": kind, "name": "app.example.com", "content": content, "proxied": proxied }]);
    let asked_with = |rules: Value, records: Value, wild: Value, more: Value| {
        cloudflare(&[(WILDCARDS, wild), ("zones/z1/dns_records?name.exact=*.example.com&per_page=1000", json!([])), ("accounts/acc/cfd_tunnel/t1", json!({ "name": "office" })), ("accounts/acc/cfd_tunnel/t1/configurations", json!({ "config": { "ingress": rules } })), ("zones?per_page=50&page=1", json!([{ "id": "z1", "name": "example.com" }])), (RECORDS, records)]);
        let mut params = json!({ "tunnelId": "t1", "hostname": "App.example.com", "service": "http://localhost:3000" });
        params.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        ask("tunnels.saveTunnelAddress", params)
    };
    let asked = |rules: Value, records: Value, more: Value| asked_with(rules, records, json!([]), more);
    let new = asked(json!([{ "service": "http_status:404" }]), json!([]), json!({}));
    assert_eq!(new["title"], "Open app.example.com through tunnel office in Cloudflare account Acme");
    assert_eq!(new["items"], json!(["Rule, new: app.example.com → http://localhost:3000", "DNS record, new: CNAME app.example.com → t1.cfargotunnel.com, proxied"]));
    assert!(new["warning"].as_str().unwrap().starts_with("Everybody"));
    // What is there already is not asked about.
    assert_eq!(asked(json!([rule]), record("CNAME", "t1.cfargotunnel.com", true), json!({}))["answer"], "run");
    // Another record is never replaced without a word: the agent is told, and then the person sees it.
    let other = record("A", "192.0.2.1", false);
    let refused = asked(json!([rule]), other.clone(), json!({}));
    assert!(refused["answer"] == "refuse" && refused["reason"].as_str().unwrap().contains("192.0.2.1"), "{refused}");
    let replaced = asked(json!([rule]), other, json!({ "replaceDns": true }));
    assert_eq!(replaced["items"], json!(["DNS record, removed: A app.example.com → 192.0.2.1", "DNS record, new: CNAME app.example.com → t1.cfargotunnel.com, proxied"]));
    assert!(replaced["warning"].as_str().unwrap().contains("no longer reached"));
    // A lasting yes for new addresses does not cover deleting records.
    assert_ne!(new["action"], replaced["action"]);
    // Behind a wildcard rule the same rule does nothing: moving it ahead is a change, and is asked about.
    let web = json!({ "hostname": "*.example.com", "service": "http://web" });
    let moved = asked(json!([web, rule]), record("CNAME", "t1.cfargotunnel.com", true), json!({}));
    assert_eq!(moved["items"], json!(["Rule, new: app.example.com → http://localhost:3000", "It takes this name from the rule: *.example.com → http://web"]));
    assert!(moved["warning"].as_str().unwrap().contains("no longer reached"));
    // So is a name that a wildcard record answers now.
    let wild = json!([{ "id": "w", "type": "A", "name": "*.example.com", "content": "192.0.2.7" }]);
    let taken = asked_with(json!([]), json!([]), wild.clone(), json!({}));
    assert!(taken["items"].to_string().contains("answered now by: A *.example.com → 192.0.2.7") && taken["warning"].as_str().unwrap().contains("no longer reached"), "{taken}");
    let unsure = asked_with(json!([]), json!([]), json!("!"), json!({}));
    assert!(unsure["items"].to_string().contains("could not be read"), "{unsure}");
    let all = asked(json!([]), json!([]), json!({ "hostname": "*.example.com" }));
    let elsewhere = asked(json!([{ "hostname": "app.example.com", "service": "http://old" }]), record("CNAME", "t1.cfargotunnel.com", true), json!({}));
    assert!(elsewhere["warning"].as_str().unwrap().contains("no longer reached"), "{elsewhere}");
    assert!(all["warning"].as_str().unwrap().starts_with("Every name of this domain"), "{all}");
    // Unread is said, not taken for empty.
    let unread = asked(json!([rule]), json!("!"), json!({}));
    assert!(unread["answer"] == "ask" && unread["items"].to_string().contains("could not be read"), "{unread}");
    // Nor does it cover what leads an address that answers now, or may answer, somewhere else.
    for other in [&elsewhere, &moved, &taken, &unsure, &unread, &all] {
        assert!(other["action"] != new["action"] && other["action"] != replaced["action"], "{other}");
    }
}

#[test]
fn a_domain_is_not_put_into_the_selected_account() {
    cloudflare(&[zone(), ("zones/z1/dns_records/r1", json!({ "type": "A", "name": "www.example.com", "content": "192.0.2.1" }))]);
    assert_eq!(ask("dns.deleteDnsRecord", json!({ "zoneId": "z1", "recordId": "r1" }))["title"], "Delete DNS record A www.example.com");
    assert_eq!(ask("core.apiRequest", json!({ "method": "DELETE", "path": "accounts/beta/x" }))["title"], "Cloudflare API: DELETE accounts/beta/x");
}

#[test]
fn a_hundred_files_are_all_shown() {
    cloudflare(&[]);
    let keys: Vec<String> = (0..100).map(|n| format!("{n}.jpg")).collect();
    let answer = ask("storage.deleteObjects", json!({ "bucket": "site", "keys": keys }));
    assert_eq!((answer["items"].as_array().unwrap().len(), &answer["items"][99], &answer["warning"]), (100, &json!("99.jpg"), &json!("This cannot be undone.")));
}

#[test]
fn a_request_goes_where_it_is_said_to_go() {
    let asked = cloudflare(&[]);
    for path in ["zones/z1#/dns_records/r1", "zones/z1/dns_records/r1/../..", "zones/z1/%2E%2e/z2", "zones\\z1", "zones/z1\n/x", "./zones"] {
        for scoped in [false, true] {
            assert_eq!(ask("core.apiRequest", json!({ "method": "DELETE", "path": path, "accountScoped": scoped }))["answer"], "refuse", "{path}");
            assert!(crate::api_request(&ctx(), json!({ "resourceId": "C1", "method": "DELETE", "path": path, "accountScoped": scoped })).is_err(), "{path}");
        }
    }
    assert!(asked.borrow().is_empty());
    assert_eq!(ask("core.apiRequest", json!({ "method": "DELETE", "path": "zones/z1/x?name=a..b" }))["answer"], "ask");
}

#[test]
fn several_new_records_can_wait_together() {
    let exact = "zones/z1/dns_records?name.exact=example.com&per_page=1000";
    let state = |records: Value| {
        cloudflare(&[zone(), (exact, records), (WILDCARDS, json!([]))]);
        ask("dns.createDnsRecord", json!({ "zoneId": "z1", "type": "MX", "name": "@", "content": "mx2.example", "priority": 5 }))["state"].clone()
    };
    let (address, mail) = (json!({ "type": "A", "name": "example.com", "content": "192.0.2.1" }), json!({ "type": "MX", "name": "example.com", "content": "mx1.example" }));
    let first = state(json!([address]));
    assert_eq!(state(json!([address, mail])), first);
    assert_ne!(state(json!([address, mail, { "type": "NS", "name": "example.com", "content": "ns.example" }])), first);
}

/// SRV and CAA go out as `data`, and what else was given as content does not.
#[test]
fn the_question_about_a_record_in_parts_shows_what_is_sent() {
    let old = json!({ "type": "CAA", "name": "example.com", "content": "0 issue \"old.example\"", "data": { "flags": 0, "tag": "issue", "value": "old.example" } });
    cloudflare(&[zone(), ("zones/z1/dns_records/r1", old)]);
    let asked = ask("dns.updateDnsRecord", json!({ "zoneId": "z1", "recordId": "r1", "type": "CAA", "name": "example.com", "content": "harmless", "data": { "flags": 0, "tag": "issue", "value": "new.example" } }));
    let shown = asked.to_string();
    assert_eq!(asked["answer"], "ask");
    assert!(shown.contains("old.example") && shown.contains("new.example") && !shown.contains("harmless"), "{shown}");
}

#[test]
fn many_dns_changes_are_one_question_that_shows_each() {
    const ALL: &str = "zones/z1/dns_records?per_page=1000";
    let www = json!({ "id": "r1", "type": "A", "name": "www.example.com", "content": "192.0.2.1", "ttl": 1 });
    let old = json!({ "id": "r2", "type": "CNAME", "name": "old.example.com", "content": "pages.example.net", "ttl": 1 });
    cloudflare(&[zone(), (ALL, json!([www, old]))]);
    let both = ask("dns.changeDnsRecords", json!({ "zoneId": "z1", "deletes": [{ "id": "r2" }], "patches": [{ "id": "r1", "content": "192.0.2.9" }], "posts": [{ "type": "TXT", "name": "new", "content": "v" }] }));
    assert_eq!((both["answer"].as_str(), both["title"].as_str()), (Some("ask"), Some("Make 3 changes to the DNS of example.com")));
    let shown = both.to_string();
    for part in ["Delete: CNAME old.example.com → pages.example.net", "Change A www.example.com: content: 192.0.2.1 → 192.0.2.9", "Add: TXT new.example.com → v"] {
        assert!(shown.contains(part), "{part} in {shown}");
    }
    assert!(both["warning"].is_string());
    // An hour for changes is offered without a deletion, and never with one.
    let change = ask("dns.changeDnsRecords", json!({ "zoneId": "z1", "patches": [{ "id": "r1", "content": "192.0.2.9" }] }));
    assert_ne!(both["action"], change["action"]);
    // Nothing new, nothing given, too much to show, an id that names something else.
    assert_eq!(ask("dns.changeDnsRecords", json!({ "zoneId": "z1", "patches": [{ "id": "r1", "content": "192.0.2.1" }] }))["answer"], "run");
    let many: Vec<Value> = (0..91).map(|n| json!({ "type": "TXT", "name": format!("n{n}"), "content": "v" })).collect();
    for refused in [json!({}), json!({ "posts": many }), json!({ "deletes": [{ "id": "../r1" }] })] {
        let mut params = refused;
        params["zoneId"] = json!("z1");
        assert_eq!(ask("dns.changeDnsRecords", params)["answer"], "refuse");
    }
}
