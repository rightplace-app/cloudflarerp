//! What a domain does with requests and mail before they reach a server: redirects, firewall rules and
//! mail forwarding (owner, 2026-12-28).
//!
//! Redirects and firewall rules are rules of a zone's rulesets, one ruleset for each phase. A change goes to one rule:
//! the others stay as they are.
use crate::cf::{cf_api, cf_api_all, enc, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

const ACTIONS: &[&str] = &["block", "managed_challenge", "js_challenge", "challenge", "log"];

fn phase(kind: &str) -> Result<&'static str, MethodError> {
    match kind {
        "redirect" => Ok("http_request_dynamic_redirect"),
        "firewall" => Ok("http_request_firewall_custom"),
        _ => Err(MethodError::invalid("kind is redirect or firewall")),
    }
}

/// Cloudflare answers a missing permission with "Authentication error", which sounds like a wrong password.
fn told<V>(answer: Result<V, MethodError>) -> Result<V, MethodError> {
    answer.map_err(|error| {
        if ["authentication error", "unauthorized to access"].iter().any(|sign| error.message.to_ascii_lowercase().contains(sign)) {
            return MethodError::coded("permission_missing", "This Cloudflare connection may not do that. The person signs in to Cloudflare again under Manage account on the Overview, or uses an API token with the permission.");
        }
        error
    })
}

fn id_param(params: &Value, key: &str) -> Result<String, MethodError> {
    let id = str_param(params, key)?;
    if id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { Ok(id) } else { Err(MethodError::invalid(format!("{key} is not an id of Cloudflare"))) }
}

/// The ruleset of a phase; `None` when the zone has none yet.
fn ruleset(ctx: &Ctx, resource_id: &str, zone: &str, kind: &str) -> Result<Option<Value>, MethodError> {
    match told(cf_api(ctx, resource_id, &Req::get(format!("zones/{zone}/rulesets/phases/{}/entrypoint", phase(kind)?)))) {
        Ok(found) => Ok(Some(found)),
        Err(error) if error.message.to_ascii_lowercase().contains("could not find entrypoint") || error.message.contains("404") => Ok(None),
        Err(error) => Err(error),
    }
}

fn rules_of(found: &Option<Value>) -> Vec<Value> {
    found.as_ref().and_then(|set| set["rules"].as_array().cloned()).unwrap_or_default()
}

/// A rule in words both sides use. What it cannot put into them stays in `expression`.
fn redirect_words(rule: &Value) -> Value {
    let to = &rule["action_parameters"]["from_value"];
    json!({ "id": rule["id"], "name": rule["description"], "enabled": rule["enabled"], "expression": rule["expression"],
        "to": if to["target_url"]["value"].is_string() { &to["target_url"]["value"] } else { &to["target_url"]["expression"] }, "status": to["status_code"], "keepQuery": to["preserve_query_string"] == true })
}

pub fn list_redirects(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(rules_of(&ruleset(ctx, &resource_id, &id_param(&params, "zoneId")?, "redirect")?).iter().map(redirect_words).collect())
}

pub fn list_firewall_rules(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(rules_of(&ruleset(ctx, &resource_id, &id_param(&params, "zoneId")?, "firewall")?).iter()
        .map(|rule| json!({ "id": rule["id"], "name": rule["description"], "enabled": rule["enabled"], "expression": rule["expression"], "action": rule["action"] })).collect())
}

/// A text inside Cloudflare's rule language.
fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The rule for a redirect: requests to `host` (and `path`) go to `to`.
pub fn redirect_rule(params: &Value) -> Result<Map<String, Value>, MethodError> {
    let host = str_param(params, "host")?.to_ascii_lowercase();
    if !host.contains('.') || host.chars().any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))) {
        return Err(MethodError::invalid("host is a name such as shop.example.com"));
    }
    let to = str_param(params, "to")?;
    if !(to.starts_with("https://") || to.starts_with("http://")) || to.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(MethodError::invalid("to is a whole address such as https://example.com/new"));
    }
    let status = params["status"].as_u64().unwrap_or(301);
    if ![301, 302, 307, 308].contains(&status) {
        return Err(MethodError::invalid("status is 301, 302, 307 or 308"));
    }
    let mut expression = format!("(http.host eq {}", quoted(&host));
    if let Some(path) = params["path"].as_str().filter(|path| !path.is_empty() && *path != "/") {
        if !path.starts_with('/') || path.chars().any(char::is_control) {
            return Err(MethodError::invalid("path begins with /"));
        }
        expression.push_str(&if params["pathBegins"] == true { format!(" and starts_with(http.request.uri.path, {})", quoted(path)) } else { format!(" and http.request.uri.path eq {}", quoted(path)) });
    }
    expression.push(')');
    let target = if params["keepPath"] == true { json!({ "expression": format!("concat({}, http.request.uri.path)", quoted(to.trim_end_matches('/'))) }) } else { json!({ "value": to }) };
    let name = params["name"].as_str().filter(|name| !name.trim().is_empty()).map_or_else(|| format!("{host}{} to {to}", params["path"].as_str().unwrap_or_default()), str::to_owned);
    let Value::Object(rule) = json!({
        "action": "redirect", "description": name, "enabled": params["enabled"] != false, "expression": expression,
        "action_parameters": { "from_value": { "target_url": target, "status_code": status, "preserve_query_string": params["keepQuery"] != false } },
    }) else { unreachable!() };
    Ok(rule)
}

fn firewall_rule(params: &Value) -> Result<Map<String, Value>, MethodError> {
    let action = str_param(params, "action")?;
    if !ACTIONS.contains(&action.as_str()) {
        return Err(MethodError::invalid(format!("action is one of {}", ACTIONS.join(", "))));
    }
    let Value::Object(rule) = json!({ "action": action, "description": str_param(params, "name")?, "enabled": params["enabled"] != false, "expression": str_param(params, "expression")? }) else { unreachable!() };
    Ok(rule)
}

/// Adds the rule, or puts it in the place of the one `ruleId` names.
fn save(ctx: &Ctx, params: &Value, kind: &str, rule: Map<String, Value>) -> R {
    let (resource_id, zone) = (str_param(params, "resourceId")?, id_param(params, "zoneId")?);
    let found = ruleset(ctx, &resource_id, &zone, kind)?;
    let name = rule["description"].as_str().unwrap_or_default().to_owned();
    let sent = match (&found, params["ruleId"].as_str()) {
        (Some(set), Some(_)) => {
            let id = id_param(params, "ruleId")?;
            if !rules_of(&found).iter().any(|one| one["id"] == id.as_str()) {
                return Err(MethodError::new(format!("There is no such {kind} rule. Nothing was changed.")));
            }
            Req::new("PATCH", format!("zones/{zone}/rulesets/{}/rules/{id}", str_param(set, "id")?)).body(Value::Object(rule))
        }
        (None, Some(_)) => return Err(MethodError::new(format!("There is no such {kind} rule. Nothing was changed."))),
        (Some(set), None) => Req::new("POST", format!("zones/{zone}/rulesets/{}/rules", str_param(set, "id")?)).body(Value::Object(rule)),
        (None, None) => Req::new("POST", format!("zones/{zone}/rulesets")).body(json!({ "name": "default", "kind": "zone", "phase": phase(kind)?, "rules": [rule] })),
    };
    let set = told(cf_api(ctx, &resource_id, &sent))?;
    log_activity(ctx, &resource_id, &format!("Saved {kind} rule {name}"));
    let id = params["ruleId"].as_str().map_or_else(|| set["rules"].as_array().and_then(|all| all.iter().rev().find(|one| one["description"] == name.as_str())).map_or(Value::Null, |one| one["id"].clone()), |id| json!(id));
    Ok(json!({ "ruleId": id, "name": name }))
}

pub fn save_redirect(ctx: &Ctx, params: Value) -> R {
    save(ctx, &params, "redirect", redirect_rule(&params)?)
}

pub fn save_firewall_rule(ctx: &Ctx, params: Value) -> R {
    save(ctx, &params, "firewall", firewall_rule(&params)?)
}

pub fn delete_rule(ctx: &Ctx, params: Value) -> R {
    let (resource_id, zone, rule, kind) = (str_param(&params, "resourceId")?, id_param(&params, "zoneId")?, id_param(&params, "ruleId")?, str_param(&params, "kind")?);
    let found = ruleset(ctx, &resource_id, &zone, &kind)?;
    // An id of another ruleset would delete something else.
    let (Some(set), true) = (&found, rules_of(&found).iter().any(|one| one["id"] == rule.as_str())) else {
        return Err(MethodError::new(format!("There is no such {kind} rule. Nothing was changed.")));
    };
    told(cf_api(ctx, &resource_id, &Req::new("DELETE", format!("zones/{zone}/rulesets/{}/rules/{rule}", str_param(set, "id")?))))?;
    log_activity(ctx, &resource_id, &format!("Deleted a {kind} rule"));
    Ok(json!({ "deleted": rule }))
}

// ── Mail forwarding ──────────────────────────────────────────────────

fn mail_words(rule: &Value) -> Value {
    let action = &rule["actions"][0];
    json!({ "id": rule["id"], "address": if rule["matchers"][0]["type"] == "all" { &Value::Null } else { &rule["matchers"][0]["value"] }, "does": action["type"], "to": action["value"][0], "enabled": rule["enabled"], "name": rule["name"] })
}

fn account(ctx: &Ctx, resource_id: &str) -> Result<String, MethodError> {
    let connection = ctx.op("cloudServers.connection", json!({ "resourceId": resource_id }))?;
    connection["selectedAccountId"].as_str().filter(|id| !id.is_empty()).map(str::to_owned).ok_or_else(|| MethodError::new("No Cloudflare account is selected."))
}

/// `{status, enabled, forwards: [{id, address, does, to, enabled}], rest, addresses: [{email, verified}]}`: `rest` is what
/// happens to mail for every other name of the domain; mail goes only to an address that was verified.
pub fn get_mail_forwarding(ctx: &Ctx, params: Value) -> R {
    let (resource_id, zone) = (str_param(&params, "resourceId")?, id_param(&params, "zoneId")?);
    let settings = told(cf_api(ctx, &resource_id, &Req::get(format!("zones/{zone}/email/routing"))))?;
    let rules = told(cf_api_all(ctx, &resource_id, &Req::get(format!("zones/{zone}/email/routing/rules"))))?;
    // A domain that never used it has none.
    let rest = cf_api(ctx, &resource_id, &Req::get(format!("zones/{zone}/email/routing/rules/catch_all"))).unwrap_or(Value::Null);
    let addresses = told(cf_api_all(ctx, &resource_id, &Req::get(format!("accounts/{}/email/routing/addresses", account(ctx, &resource_id)?))))?;
    Ok(json!({
        "domain": settings["name"], "enabled": settings["enabled"], "status": settings["status"],
        "forwards": rules.iter().filter(|rule| rule["matchers"][0]["type"] != "all").map(mail_words).collect::<Vec<_>>(), "rest": mail_words(&rest),
        "addresses": addresses.iter().map(|one| json!({ "email": one["email"], "verified": !one["verified"].is_null() })).collect::<Vec<_>>(),
    }))
}

fn email(params: &Value, key: &str) -> Result<String, MethodError> {
    let text = str_param(params, key)?;
    let fine = text.len() <= 90 && text.split('@').count() == 2 && text.split('@').all(|part| !part.is_empty()) && !text.chars().any(|c| c.is_whitespace() || c.is_control());
    if fine { Ok(text) } else { Err(MethodError::invalid(format!("{key} is a mail address of up to 90 characters"))) }
}

/// Mail for `address` goes to `to`; `address` `*` is every name of the domain without a forward of its own.
pub fn save_mail_forward(ctx: &Ctx, params: Value) -> R {
    let (resource_id, zone, to) = (str_param(&params, "resourceId")?, id_param(&params, "zoneId")?, email(&params, "to")?);
    let actions = json!([{ "type": "forward", "value": [to] }]);
    let base = format!("zones/{zone}/email/routing/rules");
    if params["address"] == "*" {
        let made = told(cf_api(ctx, &resource_id, &Req::new("PUT", format!("{base}/catch_all")).body(json!({ "matchers": [{ "type": "all" }], "actions": actions, "enabled": true }))))?;
        log_activity(ctx, &resource_id, "Changed where the rest of the mail goes");
        return Ok(mail_words(&made));
    }
    let address = email(&params, "address")?;
    let body = json!({ "matchers": [{ "type": "literal", "field": "to", "value": address }], "actions": actions, "enabled": true, "name": format!("{address} to {to}") });
    // One name has one forward: the one that is there is changed.
    let there = told(cf_api_all(ctx, &resource_id, &Req::get(base.clone())))?.into_iter().find(|rule| rule["matchers"][0]["value"].as_str().is_some_and(|now| now.eq_ignore_ascii_case(&address)));
    let req = match there.as_ref().and_then(|rule| rule["id"].as_str()) {
        Some(id) => Req::new("PUT", format!("{base}/{}", enc(id))),
        None => Req::new("POST", base),
    };
    let made = told(cf_api(ctx, &resource_id, &req.body(body)))?;
    log_activity(ctx, &resource_id, &format!("Mail for {address} goes to {to}"));
    Ok(mail_words(&made))
}

pub fn delete_mail_forward(ctx: &Ctx, params: Value) -> R {
    let (resource_id, zone, rule) = (str_param(&params, "resourceId")?, id_param(&params, "zoneId")?, id_param(&params, "ruleId")?);
    told(cf_api(ctx, &resource_id, &Req::new("DELETE", format!("zones/{zone}/email/routing/rules/{rule}"))))?;
    log_activity(ctx, &resource_id, "Deleted a mail forward");
    Ok(json!({ "deleted": rule }))
}

/// Cloudflare sends a mail to the address; it can be used once somebody there said yes.
pub fn add_mail_address(ctx: &Ctx, params: Value) -> R {
    let (resource_id, email) = (str_param(&params, "resourceId")?, email(&params, "email")?);
    let made = told(cf_api(ctx, &resource_id, &Req::new("POST", format!("accounts/{}/email/routing/addresses", account(ctx, &resource_id)?)).body(json!({ "email": email }))))?;
    log_activity(ctx, &resource_id, &format!("Asked {email} to accept forwarded mail"));
    Ok(json!({ "email": made["email"], "verified": !made["verified"].is_null() }))
}

/// Gives the domain's mail to Cloudflare: its MX and SPF records are added and locked.
pub fn enable_mail_forwarding(ctx: &Ctx, params: Value) -> R {
    let (resource_id, zone) = (str_param(&params, "resourceId")?, id_param(&params, "zoneId")?);
    let made = told(cf_api(ctx, &resource_id, &Req::new("POST", format!("zones/{zone}/email/routing/dns")).body(json!({}))))?;
    log_activity(ctx, &resource_id, "Turned on mail forwarding");
    Ok(json!({ "enabled": made["enabled"], "status": made["status"] }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    type Sent = Rc<RefCell<Vec<(String, String, Value)>>>;
    /// Cloudflare with these answers to GET; 404 for the rest. Gives back the changes.
    fn world(things: Vec<(&'static str, Value)>) -> Sent {
        let sent: Sent = Default::default();
        let log = sent.clone();
        set_op_handler(move |op, p| Ok::<_, (String, String)>(match op {
            "cloudServers.connection" => json!({ "selectedAccountId": "acc" }),
            "http.requestAuthed" => {
                let (method, path) = (p["method"].as_str().unwrap(), p["path"].as_str().unwrap());
                let bare = path.split('?').next().unwrap();
                let answer = |status: u64, body: Value| json!({ "status": status, "ok": status == 200, "headers": {}, "body": body.to_string() });
                if method != "GET" {
                    let body = p["body"].as_str().map_or(Value::Null, |text| serde_json::from_str(text).unwrap());
                    log.borrow_mut().push((method.into(), path.into(), body.clone()));
                    return Ok(answer(200, json!({ "success": true, "result": { "id": "set", "rules": [{ "id": "new", "description": body["description"] }], "matchers": body["matchers"], "actions": body["actions"] } })));
                }
                match things.iter().find(|(at, _)| *at == bare) {
                    Some((_, thing)) if thing == "no" => answer(403, json!({ "success": false, "errors": [{ "message": "Authentication error" }] })),
                    Some((_, thing)) => answer(200, json!({ "success": true, "result": thing })),
                    None => answer(404, json!({ "success": false, "errors": [{ "message": "could not find entrypoint ruleset in the \"x\" phase" }] })),
                }
            }
            _ => Value::Null,
        }));
        sent
    }
    fn call(run: fn(&Ctx, Value) -> R, mut params: Value) -> Result<Value, MethodError> {
        params["resourceId"] = json!("C1");
        params["zoneId"] = json!("z1");
        run(&Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) }, params)
    }
    const REDIRECTS: &str = "zones/z1/rulesets/phases/http_request_dynamic_redirect/entrypoint";
    const FIREWALL: &str = "zones/z1/rulesets/phases/http_request_firewall_custom/entrypoint";

    #[test]
    fn the_first_rule_makes_the_ruleset_and_the_next_join_it() {
        let sent = world(vec![]);
        assert_eq!(call(list_redirects, json!({})).unwrap(), json!([]));
        call(save_redirect, json!({ "host": "Old.test", "to": "https://new.test/", "keepPath": true })).unwrap();
        let (method, path, body) = sent.borrow()[0].clone();
        assert_eq!((method.as_str(), path.as_str(), &body["phase"]), ("POST", "zones/z1/rulesets", &json!("http_request_dynamic_redirect")));
        assert_eq!(body["rules"][0]["expression"], r#"(http.host eq "old.test")"#);
        assert_eq!(body["rules"][0]["action_parameters"], json!({ "from_value": { "target_url": { "expression": r#"concat("https://new.test", http.request.uri.path)"# }, "status_code": 301, "preserve_query_string": true } }));

        let sent = world(vec![(REDIRECTS, json!({ "id": "set", "rules": [{ "id": "r1", "description": "A", "expression": "x", "enabled": true, "action_parameters": { "from_value": { "target_url": { "value": "https://a.test" }, "status_code": 302 } } }] }))]);
        assert_eq!(call(list_redirects, json!({})).unwrap()[0], json!({ "id": "r1", "name": "A", "enabled": true, "expression": "x", "to": "https://a.test", "status": 302, "keepQuery": false }));
        assert_eq!(call(save_redirect, json!({ "host": "a.test", "path": "/old\"x", "pathBegins": true, "to": "https://a.test/new", "status": 302, "name": "B" })).unwrap(), json!({ "ruleId": "new", "name": "B" }));
        call(save_redirect, json!({ "ruleId": "r1", "host": "a.test", "to": "https://b.test" })).unwrap();
        call(delete_rule, json!({ "ruleId": "r1", "kind": "redirect" })).unwrap();
        let sent = sent.borrow();
        assert_eq!((sent[0].0.as_str(), sent[0].1.as_str(), &sent[0].2["expression"]), ("POST", "zones/z1/rulesets/set/rules", &json!(r#"(http.host eq "a.test" and starts_with(http.request.uri.path, "/old\"x"))"#)));
        assert_eq!((sent[1].0.as_str(), sent[1].1.as_str()), ("PATCH", "zones/z1/rulesets/set/rules/r1"));
        assert_eq!((sent[2].0.as_str(), sent[2].1.as_str()), ("DELETE", "zones/z1/rulesets/set/rules/r1"));
        for wrong in [json!({ "ruleId": "gone", "host": "a.test", "to": "https://b.test" }), json!({ "host": "a.test", "to": "b.test" }), json!({ "host": "a b", "to": "https://b.test" }), json!({ "host": "a.test", "to": "https://b.test", "status": 200 })] {
            assert!(call(save_redirect, wrong.clone()).is_err(), "{wrong}");
        }
        assert!(call(delete_rule, json!({ "ruleId": "r9", "kind": "redirect" })).is_err());
    }

    #[test]
    fn a_firewall_rule_and_a_missing_permission_in_plain_words() {
        let sent = world(vec![(FIREWALL, json!({ "id": "fw", "rules": [] }))]);
        call(save_firewall_rule, json!({ "name": "No bots", "expression": "(cf.client.bot)", "action": "managed_challenge" })).unwrap();
        assert_eq!(sent.borrow()[0].2, json!({ "action": "managed_challenge", "description": "No bots", "enabled": true, "expression": "(cf.client.bot)" }));
        assert!(call(save_firewall_rule, json!({ "name": "x", "expression": "x", "action": "allow" })).is_err());
        world(vec![(FIREWALL, json!("no"))]);
        assert_eq!(call(list_firewall_rules, json!({})).unwrap_err().code.as_deref(), Some("permission_missing"));
    }

    #[test]
    fn mail_has_one_forward_for_a_name() {
        let rules = json!([{ "id": "m1", "matchers": [{ "type": "literal", "field": "to", "value": "info@a.test" }], "actions": [{ "type": "forward", "value": ["x@b.test"] }], "enabled": true, "name": "n" }]);
        let sent = world(vec![("zones/z1/email/routing", json!({ "name": "a.test", "enabled": true, "status": "ready" })), ("zones/z1/email/routing/rules", rules), ("zones/z1/email/routing/rules/catch_all", json!({ "matchers": [{ "type": "all" }], "actions": [{ "type": "drop" }], "enabled": false })), ("accounts/acc/email/routing/addresses", json!([{ "email": "x@b.test", "verified": "2026" }, { "email": "y@b.test", "verified": null }]))]);
        let found = call(get_mail_forwarding, json!({})).unwrap();
        assert_eq!((&found["status"], &found["forwards"][0]["to"], &found["rest"]["does"], &found["addresses"][1]["verified"]), (&json!("ready"), &json!("x@b.test"), &json!("drop"), &json!(false)));
        call(save_mail_forward, json!({ "address": "Info@a.test", "to": "y@b.test" })).unwrap();
        call(save_mail_forward, json!({ "address": "new@a.test", "to": "y@b.test" })).unwrap();
        call(save_mail_forward, json!({ "address": "*", "to": "y@b.test" })).unwrap();
        let sent = sent.borrow();
        assert_eq!(sent.iter().map(|(method, path, _)| format!("{method} {}", path.trim_start_matches("zones/z1/email/routing/"))).collect::<Vec<_>>(), ["PUT rules/m1", "POST rules", "PUT rules/catch_all"]);
        assert_eq!(sent[1].2["actions"], json!([{ "type": "forward", "value": ["y@b.test"] }]));
        assert!(call(save_mail_forward, json!({ "address": "info", "to": "y@b.test" })).is_err());
    }
}
