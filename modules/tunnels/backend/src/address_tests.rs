use super::*;
use rp_applet_guest::testing::set_op_handler;
use std::{cell::RefCell, rc::Rc};

const TUNNEL: &str = "accounts/acc/cfd_tunnel/t1";
const CONFIG: &str = "accounts/acc/cfd_tunnel/t1/configurations";
const EXACT: &str = "zones/z1/dns_records?name.exact=app.example.com&per_page=1000";
const WILD: &str = "zones/z1/dns_records?name.startswith=*.&per_page=1000";
type Sent = Rc<RefCell<Vec<(String, String, Value)>>>;

/// Cloudflare with an office tunnel for app.example.com that works; `changes` replaces parts of it.
fn world(changes: &[(&'static str, Value)]) -> Sent {
    let mut things = vec![
        ("zones", json!([{ "id": "z1", "name": "example.com", "status": "active", "paused": false, "account": { "id": "acc" } }])),
        (TUNNEL, json!({ "id": "t1", "name": "office", "status": "healthy", "config_src": "cloudflare" })),
        ("accounts/acc/cfd_tunnel", json!([{ "id": "t1", "name": "office", "status": "healthy", "config_src": "cloudflare" }])),
        (CONFIG, json!({ "config": { "warp-routing": { "enabled": true }, "ingress": [{ "hostname": "app.example.com", "service": "http://localhost:3000" }, { "service": "http_status:404" }] } })),
        (EXACT, json!([{ "id": "r1", "type": "CNAME", "name": "app.example.com", "content": "t1.cfargotunnel.com", "proxied": true }])),
        (WILD, json!([])),
    ];
    for (path, thing) in changes {
        things.retain(|(at, _)| at != path);
        things.push((path, thing.clone()));
    }
    let sent: Sent = Default::default();
    let log = sent.clone();
    set_op_handler(move |op, p| Ok::<_, (String, String)>(match op {
        "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
        "http.requestAuthed" => {
            let (method, path) = (p["method"].as_str().unwrap(), p["path"].as_str().unwrap());
            let answer = |status: u64, body: Value| json!({ "status": status, "ok": status == 200, "headers": {}, "body": body.to_string() });
            let refuse = |message: &str| answer(403, json!({ "success": false, "errors": [{ "message": message }] }));
            if method != "GET" {
                log.borrow_mut().push((method.into(), path.into(), serde_json::from_str(p["body"].as_str().unwrap()).unwrap()));
                return Ok(if things.iter().any(|(at, _)| *at == "no DNS changes") && path.contains("dns_records") { refuse("Authentication error") } else { answer(200, json!({ "success": true, "result": {} })) });
            }
            let bare = path.split('?').next().unwrap();
            match things.iter().find(|(at, _)| *at == path || *at == bare) {
                Some((_, thing)) if thing == "no" => refuse("Authentication error"),
                Some((_, thing)) => answer(200, json!({ "success": true, "result": thing, "result_info": { "total_pages": 1 } })),
                None => panic!("nobody expects {path}"),
            }
        }
        _ => Value::Null,
    }));
    sent
}

fn call(run: fn(&Ctx, Value) -> R, mut params: Value) -> R {
    params["resourceId"] = json!("C1");
    run(&Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) }, params)
}
fn save(more: Value) -> R {
    let mut params = json!({ "tunnelId": "t1", "hostname": "app.example.com", "service": "http://localhost:3000" });
    params.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    call(save_tunnel_address, params)
}
fn check(host: &str) -> Value {
    call(check_tunnel_address, json!({ "hostname": host })).unwrap()
}

#[test]
fn an_address_is_saved_with_its_rule_and_then_its_record() {
    let sent = world(&[(CONFIG, json!({ "config": { "warp-routing": { "enabled": true }, "ingress": [{ "hostname": "*.example.com", "service": "http://web" }, { "service": "http_status:404" }] } })), (EXACT, json!([{ "id": "t", "type": "TXT", "name": "app.example.com", "content": "x" }]))]);
    let done = save(json!({ "hostname": " App.Example.com. " })).unwrap();
    assert_eq!((&done["saved"], &done["rule"], &done["dns"]), (&json!(true), &json!("added"), &json!("added")), "{done}");
    assert_eq!(*sent.borrow(), vec![
        // Before the wildcard, which would take its requests. Everything else stays.
        ("PUT".to_owned(), CONFIG.to_owned(), json!({ "config": { "warp-routing": { "enabled": true }, "ingress": [{ "hostname": "app.example.com", "service": "http://localhost:3000" }, { "hostname": "*.example.com", "service": "http://web" }, { "service": "http_status:404" }] } })),
        ("POST".to_owned(), "zones/z1/dns_records/batch".to_owned(), json!({ "deletes": [], "patches": [], "posts": [{ "type": "CNAME", "name": "app.example.com", "content": "t1.cfargotunnel.com", "ttl": 1, "proxied": true }] })),
    ]);
}

#[test]
fn a_new_tunnel_without_any_configuration_gets_a_last_rule() {
    let sent = world(&[(CONFIG, json!({ "config": null })), (TUNNEL, json!({ "name": "office", "status": "inactive" }))]);
    let done = save(json!({})).unwrap();
    assert_eq!(sent.borrow()[0].2, json!({ "config": { "ingress": [{ "hostname": "app.example.com", "service": "http://localhost:3000" }, { "service": "http_status:404" }] } }));
    assert!(done["says"].as_str().unwrap().contains("never had a connector"), "{done}");
}

#[test]
fn what_is_right_already_is_not_sent_again() {
    let sent = world(&[]);
    let done = save(json!({})).unwrap();
    assert_eq!((&done["rule"], &done["dns"]), (&json!("kept"), &json!("kept")));
    assert!(sent.borrow().is_empty());
    // A record that is there but not proxied is only switched.
    let sent = world(&[(EXACT, json!([{ "id": "r1", "type": "CNAME", "name": "app.example.com", "content": "t1.cfargotunnel.com", "proxied": false }]))]);
    assert_eq!(save(json!({})).unwrap()["dns"], "changed");
    assert_eq!(sent.borrow()[0].2, json!({ "deletes": [], "patches": [{ "id": "r1", "proxied": true }], "posts": [] }));
}

#[test]
fn a_changed_rule_keeps_its_options_and_comes_before_one_that_hides_it() {
    let own = json!({ "hostname": "app.example.com", "service": "http://old", "originRequest": { "noTLSVerify": true } });
    let (rules, what) = with_rule(&[json!({ "hostname": "*.example.com", "service": "http://web" }), own, json!({ "service": "http_status:503" })], "app.example.com", "http://new");
    assert_eq!(what, "changed");
    assert_eq!(rules, vec![json!({ "hostname": "app.example.com", "service": "http://new", "originRequest": { "noTLSVerify": true } }), json!({ "hostname": "*.example.com", "service": "http://web" }), json!({ "service": "http_status:503" })]);
    // A rule for one path of the name stays ahead of the one for the rest.
    let api = json!({ "hostname": "app.example.com", "path": "/api", "service": "http://api" });
    let (rules, what) = with_rule(&[api.clone(), json!({ "service": "http_status:404" })], "app.example.com", "http://new");
    assert_eq!((what, &rules[0], text(&rules[1], "service")), ("added", &api, "http://new"));
}

#[test]
fn a_name_that_leads_elsewhere_is_replaced_only_on_a_word() {
    let there = (EXACT, json!([{ "id": "a1", "type": "A", "name": "app.example.com", "content": "192.0.2.1", "proxied": true }, { "id": "t", "type": "TXT", "name": "app.example.com", "content": "x" }]));
    let sent = world(&[there.clone()]);
    let answer = save(json!({ "service": "http://localhost:9" })).unwrap();
    assert_eq!((&answer["saved"], &answer["inTheWay"]), (&json!(false), &json!(["A app.example.com → 192.0.2.1"])));
    assert!(sent.borrow().is_empty(), "the rule is not saved either");
    let sent = world(&[there]);
    assert_eq!(save(json!({ "replaceDns": true })).unwrap()["dns"], "replaced");
    assert_eq!(sent.borrow()[0].2["deletes"], json!([{ "id": "a1" }]));
    assert_eq!(sent.borrow()[0].2["posts"][0]["content"], "t1.cfargotunnel.com");
}

#[test]
fn nothing_is_written_where_it_could_not_work() {
    let zone = |more: Value| { let mut one = json!({ "id": "z1", "name": "example.com" }); one.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); ("zones", json!([one])) };
    for (changes, said) in [
        (vec![(TUNNEL, json!({ "name": "office", "config_src": "local" }))], "a file on its own computer"),
        (vec![("zones", json!([]))], "belongs to no domain"),
        (vec![zone(json!({ "account": { "id": "other" } }))], "another Cloudflare account"),
        (vec![(EXACT, json!([{ "type": "NS", "name": "app.example.com", "content": "ns1.x" }]))], "other name servers"),
        (vec![(EXACT, json!("no"))], "could not be read: Authentication error"),
        (vec![(CONFIG, json!("no"))], "Authentication error"),
    ] {
        let sent = world(&changes);
        let error = save(json!({ "service": "http://new" })).unwrap_err().message;
        assert!(error.contains(said), "{error}");
        assert!(sent.borrow().is_empty(), "{said}");
    }
    world(&[]);
    for bad in [json!({ "hostname": "https://app.example.com" }), json!({ "hostname": "app.example.com/x" }), json!({ "hostname": "localhost" }), json!({ "hostname": "a..example.com" }), json!({ "service": "localhost:3000" }), json!({ "service": "http://" })] {
        assert!(save(bad.clone()).is_err(), "{bad}");
    }
}

#[test]
fn a_rule_without_its_record_is_told_as_that() {
    let sent = world(&[("no DNS changes", Value::Null), (EXACT, json!([]))]);
    let error = save(json!({ "service": "http://new" })).unwrap_err().message;
    assert!(error.contains("rule for app.example.com is saved") && error.contains("Authentication error"), "{error}");
    assert_eq!(sent.borrow().len(), 2);
}

#[test]
fn the_first_thing_that_is_wrong_is_told() {
    let record = |more: Value| { let mut one = json!({ "type": "CNAME", "name": "app.example.com", "content": "t1.cfargotunnel.com", "proxied": true }); one.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); (EXACT, json!([one])) };
    let tunnels = |more: Value| { let mut one = json!({ "id": "t1", "name": "office", "status": "healthy" }); one.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); ("accounts/acc/cfd_tunnel", json!([one])) };
    let rules = |ingress: Value| (CONFIG, json!({ "config": { "ingress": ingress } }));
    for (change, ok, reason) in [
        (("nothing", Value::Null), json!(true), "ready"),
        (("zones", json!([])), json!(false), "no-domain"),
        (("zones", json!([{ "id": "z1", "name": "example.com", "status": "pending", "name_servers": ["a.ns", "b.ns"] }])), json!(false), "domain-not-active"),
        (("zones", json!([{ "id": "z1", "name": "example.com", "status": "active", "paused": true }])), json!(false), "domain-paused"),
        ((EXACT, json!([])), json!(false), "no-record"),
        (record(json!({ "type": "A", "content": "192.0.2.1" })), json!(false), "other-target"),
        (record(json!({ "proxied": false })), json!(false), "not-proxied"),
        (record(json!({ "content": "gone.cfargotunnel.com" })), json!(false), "no-tunnel"),
        (tunnels(json!({ "status": "down" })), json!(false), "no-connector"),
        (tunnels(json!({ "status": "inactive" })), json!(false), "no-connector"),
        (tunnels(json!({ "config_src": "local" })), Value::Null, "rules-elsewhere"),
        (rules(json!([{ "hostname": "other.example.com", "service": "http://x" }, { "service": "http_status:404" }])), json!(false), "no-rule"),
        (rules(json!([{ "hostname": "app.example.com", "path": "/api", "service": "http://x" }, { "service": "http_status:404" }])), json!(true), "paths-only"),
    ] {
        let sent = world(&[change]);
        let answer = check("app.example.com");
        assert_eq!((&answer["ok"], &answer["reason"]), (&ok, &json!(reason)), "{answer}");
        assert!(sent.borrow().is_empty());
    }
}

#[test]
fn a_wildcard_record_answers_only_a_name_without_records() {
    let wild = (WILD, json!([{ "type": "CNAME", "name": "*.example.com", "content": "t1.cfargotunnel.com", "proxied": true }]));
    world(&[(EXACT, json!([])), wild.clone()]);
    assert_eq!(check("app.example.com")["reason"], "ready");
    world(&[(EXACT, json!([{ "type": "TXT", "name": "app.example.com", "content": "x" }])), wild]);
    assert_eq!(check("app.example.com")["reason"], "no-record");
}

#[test]
fn a_name_two_levels_down_is_told_about_its_certificate() {
    assert_eq!(certificate_note("app.example.com", "example.com"), None);
    assert_eq!(certificate_note("example.com", "example.com"), None);
    assert!(certificate_note("a.b.example.com", "example.com").is_some());
}
