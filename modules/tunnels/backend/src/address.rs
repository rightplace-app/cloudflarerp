//! A public address of a tunnel: its rule and its DNS record in one step, and why an address does not open.
//!
//! A tunnel answers at an address only when both are there. What `saveTunnelAddress` would replace is
//! shown to the person by `../../../../backend/src/approval.rs` (`tunnel_address`), which looks for the same records.

use crate::cf::{account_id, cf_api, cf_api_all, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const TARGET: &str = ".cfargotunnel.com";
const NOT_FOUND: &str = "http_status:404";

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

/// The name as Cloudflare keeps it. A whole address or a path is refused, so that nothing is saved for another name.
fn host_param(params: &Value) -> Result<String, MethodError> {
    let host = str_param(params, "hostname")?.trim().trim_end_matches('.').to_ascii_lowercase();
    let labels = host.strip_prefix("*.").unwrap_or(&host);
    let plain = labels.contains('.') && labels.split('.').all(|label| !label.is_empty() && label.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')));
    if !plain {
        return Err(MethodError::invalid("hostname is a name alone, such as app.example.com: no https://, no path. A name in another script is written as xn--…"));
    }
    Ok(host)
}

fn service_param(params: &Value) -> Result<String, MethodError> {
    let service = str_param(params, "service")?.trim().to_owned();
    let known = ["http://", "https://", "tcp://", "ssh://", "rdp://", "smb://", "unix:"].iter().any(|start| service.strip_prefix(start).is_some_and(|rest| !rest.is_empty()));
    if !known || service.contains(char::is_whitespace) {
        return Err(MethodError::invalid("service is where the connector reaches the app, such as http://localhost:3000"));
    }
    Ok(service)
}

/// The domain a name belongs to: the longest one, for `shop.example.com` may be a domain of its own.
fn zone_of(ctx: &Ctx, resource_id: &str, host: &str) -> Result<Option<Value>, MethodError> {
    let zones = cf_api_all(ctx, resource_id, &Req::get("zones"))?;
    Ok(zones.into_iter().filter(|zone| {
        let name = text(zone, "name").to_ascii_lowercase();
        !name.is_empty() && (host == name || host.ends_with(&format!(".{name}")))
    }).max_by_key(|zone| text(zone, "name").len()))
}

fn records(ctx: &Ctx, resource_id: &str, zone_id: &str, filter: &str, value: &str) -> Result<Vec<Value>, MethodError> {
    let found = cf_api(ctx, resource_id, &Req::get(format!("zones/{zone_id}/dns_records")).query(filter, value).query("per_page", 1000))
        .map_err(|e| MethodError::new(format!("The DNS records could not be read: {}", e.message)))?;
    Ok(found.as_array().cloned().unwrap_or_default())
}

fn is_address(record: &Value) -> bool {
    matches!(text(record, "type"), "A" | "AAAA" | "CNAME")
}

fn record_text(record: &Value) -> String {
    format!("{} {} → {}", text(record, "type"), text(record, "name"), text(record, "content"))
}

/// Whether a rule for `rule_host` takes the requests for `host`. An empty one takes all; `*.example.com` every name below.
fn takes(rule_host: &str, host: &str) -> bool {
    let rule_host = rule_host.trim().to_ascii_lowercase();
    rule_host.is_empty() || rule_host == "*" || rule_host == host || rule_host.strip_prefix('*').is_some_and(|below| host.ends_with(below))
}

/// The rules with this address among them. The first rule that fits is used, so a new one stands before the first
/// that would take its requests. A rule the name has already keeps its options.
fn with_rule(ingress: &[Value], host: &str, service: &str) -> (Vec<Value>, &'static str) {
    let mut rules = ingress.to_vec();
    let own = rules.iter().position(|rule| text(rule, "hostname").eq_ignore_ascii_case(host) && text(rule, "path").is_empty());
    let first = rules.iter().position(|rule| text(rule, "path").is_empty() && takes(text(rule, "hostname"), host));
    if own.is_some() && own == first && text(&rules[own.unwrap_or_default()], "service") == service {
        return (rules, "kept");
    }
    let mut rule = match own {
        Some(at) => rules.remove(at),
        None => json!({ "hostname": host }),
    };
    rule["service"] = json!(service);
    rules.insert(first.unwrap_or(rules.len()), rule);
    if !rules.last().is_some_and(|last| text(last, "hostname").is_empty() && text(last, "path").is_empty()) {
        rules.push(json!({ "service": NOT_FOUND }));
    }
    (rules, if own.is_some() { "changed" } else { "added" })
}

/// Cloudflare's free certificate covers the domain and one level below it.
fn certificate_note(host: &str, zone: &str) -> Option<String> {
    let below = host.strip_suffix(zone)?.trim_end_matches('.');
    below.contains('.').then(|| format!("{host} is more than one level below {zone}: Cloudflare's free certificate does not cover it, so browsers refuse it unless the domain has a certificate for it."))
}

fn connector_words(tunnel: &Value) -> Option<String> {
    let name = text(tunnel, "name");
    match text(tunnel, "status") {
        "healthy" | "degraded" => None,
        "down" => Some(format!("The connector of tunnel {name} does not run now. Start cloudflared on the computer it is installed on.")),
        _ => Some(format!("Tunnel {name} has never had a connector. Its command is in Cloudflare's dashboard, under Zero Trust > Networks > Tunnels.")),
    }
}

/// `{ tunnelId, hostname, service, replaceDns? }`. Everything is read before anything is written. The rule comes first:
/// an address without a rule would answer 404.
pub(crate) fn save_tunnel_address(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let tunnel_id = str_param(&params, "tunnelId")?;
    let (host, service) = (host_param(&params)?, service_param(&params)?);
    let account = account_id(ctx, &resource_id)?;
    let base = format!("accounts/{account}/cfd_tunnel/{tunnel_id}");
    let tunnel = cf_api(ctx, &resource_id, &Req::get(base.clone()))?;
    let name = text(&tunnel, "name").to_owned();
    if text(&tunnel, "config_src") == "local" {
        return Err(MethodError::new(format!("Tunnel {name} takes its rules from a file on its own computer, so a rule saved here would do nothing. Nothing was changed.")));
    }
    let zone = zone_of(ctx, &resource_id, &host)?.ok_or_else(|| MethodError::new(format!("{host} belongs to no domain of this Cloudflare sign-in. Nothing was changed.")))?;
    if zone["account"]["id"].as_str().is_some_and(|id| id != account) {
        return Err(MethodError::new(format!("{} is in another Cloudflare account than tunnel {name}. A tunnel answers only for domains of its own account. Nothing was changed.", text(&zone, "name"))));
    }
    let zone_id = text(&zone, "id").to_owned();

    let target = format!("{tunnel_id}{TARGET}");
    let there = records(ctx, &resource_id, &zone_id, "name.exact", &host)?;
    if there.iter().any(|record| text(record, "type") == "NS") {
        return Err(MethodError::new(format!("{host} is handed to other name servers, so a record here would not be used. Nothing was changed.")));
    }
    let (own, others): (Vec<Value>, Vec<Value>) = there.into_iter().filter(is_address).partition(|record| text(record, "type") == "CNAME" && text(record, "content").eq_ignore_ascii_case(&target));
    if !others.is_empty() && params["replaceDns"] != true {
        return Ok(json!({ "saved": false, "hostname": host, "inTheWay": others.iter().map(record_text).collect::<Vec<_>>(),
            "says": format!("{host} already leads somewhere else. Nothing was changed. replaceDns: true puts the tunnel in its place.") }));
    }

    let path = format!("{base}/configurations");
    let read = cf_api(ctx, &resource_id, &Req::get(path.clone()))?;
    let mut config = if read["config"].is_object() { read["config"].clone() } else { json!({}) };
    let (rules, rule) = with_rule(config["ingress"].as_array().map(Vec::as_slice).unwrap_or_default(), &host, &service);
    if rule != "kept" {
        config["ingress"] = json!(rules);
        cf_api(ctx, &resource_id, &Req::new("PUT", path).body(json!({ "config": config })))?;
        log_activity(ctx, &resource_id, &format!("Tunnel {name}: {host} leads to {service}"));
    }

    let deletes: Vec<Value> = others.iter().map(|record| json!({ "id": record["id"] })).collect();
    let patches: Vec<Value> = own.iter().filter(|record| record["proxied"] != true).map(|record| json!({ "id": record["id"], "proxied": true })).collect();
    let posts = if own.is_empty() { vec![json!({ "type": "CNAME", "name": host, "content": target, "ttl": 1, "proxied": true })] } else { vec![] };
    let dns = if !deletes.is_empty() { "replaced" } else if !posts.is_empty() { "added" } else if !patches.is_empty() { "changed" } else { "kept" };
    if dns != "kept" {
        // One call: Cloudflare makes all of these changes or none, so the name is never left without a record.
        let body = json!({ "deletes": deletes, "patches": patches, "posts": posts });
        cf_api(ctx, &resource_id, &Req::new("POST", format!("zones/{zone_id}/dns_records/batch")).body(body))
            .map_err(|e| MethodError::new(format!("The tunnel's rule for {host} is saved, but its DNS record is not, so the address does not open yet: {}", e.message)))?;
        log_activity(ctx, &resource_id, &format!("DNS record of {host} {dns}: tunnel {name}"));
    }
    let says = [Some(format!("{host} leads through tunnel {name} to {service}.")), connector_words(&tunnel), certificate_note(&host, text(&zone, "name"))];
    Ok(json!({ "saved": true, "hostname": host, "rule": rule, "dns": dns, "status": tunnel["status"], "says": says.into_iter().flatten().collect::<Vec<_>>().join(" ") }))
}

/// `{ hostname }`: follows domain, DNS record, tunnel, connector and rule, and tells the first thing that is wrong.
/// Reads only. `ok` is null where Cloudflare cannot know.
pub(crate) fn check_tunnel_address(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let host = host_param(&params)?;
    let found = |ok: Value, reason: &str, says: String, more: Value| {
        let mut out = json!({ "hostname": host, "ok": ok, "reason": reason, "says": says });
        for (key, value) in more.as_object().into_iter().flatten() {
            out[key.as_str()] = value.clone();
        }
        Ok(out)
    };
    let wrong = |reason: &str, says: String| found(json!(false), reason, says, Value::Null);

    let Some(zone) = zone_of(ctx, &resource_id, &host)? else {
        return wrong("no-domain", format!("{host} belongs to no domain of this Cloudflare sign-in."));
    };
    let domain = text(&zone, "name");
    if !matches!(text(&zone, "status"), "active" | "") {
        let servers: Vec<&str> = zone["name_servers"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let which = if servers.is_empty() { String::new() } else { format!(": {}", servers.join(", ")) };
        return wrong("domain-not-active", format!("{domain} does not use Cloudflare's name servers yet. Set them where the domain is registered{which}."));
    }
    if zone["paused"] == true {
        return wrong("domain-paused", format!("Cloudflare is paused for {domain}, and a tunnel works only through Cloudflare."));
    }

    let zone_id = text(&zone, "id");
    let exact = records(ctx, &resource_id, zone_id, "name.exact", &host)?;
    let answers = |all: &[Value]| all.iter().filter(|record| is_address(record)).max_by_key(|record| text(record, "name").len()).cloned();
    let record = match answers(&exact) {
        Some(record) => Some(record),
        // A name with any record of its own is not answered by a wildcard.
        None if !exact.is_empty() => None,
        None => {
            let wild: Vec<Value> = records(ctx, &resource_id, zone_id, "name.startswith", "*.")?.into_iter().filter(|record| takes(text(record, "name"), &host)).collect();
            answers(&wild)
        }
    };
    let Some(record) = record else {
        return wrong("no-record", format!("{host} has no DNS record. It needs one that leads to the tunnel: save the address again."));
    };
    let content = text(&record, "content").to_ascii_lowercase();
    let Some(tunnel_id) = content.strip_suffix(TARGET) else {
        return wrong("other-target", format!("The DNS record does not lead to a tunnel: {}.", record_text(&record)));
    };
    if record["proxied"] != true {
        return wrong("not-proxied", format!("The DNS record of {} is \"DNS only\". A tunnel needs it proxied.", text(&record, "name")));
    }

    let account = account_id(ctx, &resource_id)?;
    let tunnels = cf_api_all(ctx, &resource_id, &Req::get(format!("accounts/{account}/cfd_tunnel")).query("is_deleted", false))?;
    let Some(tunnel) = tunnels.iter().find(|tunnel| text(tunnel, "id") == tunnel_id) else {
        return wrong("no-tunnel", format!("The DNS record leads to tunnel {tunnel_id}, which is not in this account: it was deleted, or it is another account's."));
    };
    let name = text(tunnel, "name");
    let through = json!({ "tunnelId": tunnel_id, "tunnel": name, "status": tunnel["status"] });
    if let Some(words) = connector_words(tunnel) {
        return found(json!(false), "no-connector", words, through);
    }
    if text(tunnel, "config_src") == "local" {
        return found(Value::Null, "rules-elsewhere", format!("The DNS record and the connector of tunnel {name} are right. Its rules are in a file on its own computer and cannot be read here: look for {host} there."), through);
    }

    let read = cf_api(ctx, &resource_id, &Req::get(format!("accounts/{account}/cfd_tunnel/{tunnel_id}/configurations")))?;
    let rules = read["config"]["ingress"].as_array().cloned().unwrap_or_default();
    let fits: Vec<&Value> = rules.iter().filter(|rule| takes(text(rule, "hostname"), &host)).collect();
    // A rule with a path answers a part of the address only.
    let rule = fits.iter().find(|rule| text(rule, "path").is_empty());
    let service = rule.map(|rule| text(rule, "service")).unwrap_or(NOT_FOUND);
    let paths: Vec<&str> = fits.iter().filter(|rule| !text(rule, "hostname").is_empty()).map(|rule| text(rule, "path")).filter(|path| !path.is_empty()).collect();
    if let Some(status) = service.strip_prefix("http_status:") {
        if paths.is_empty() {
            return found(json!(false), "no-rule", format!("Tunnel {name} has no rule for {host}, so its last rule answers with {status}."), through);
        }
        return found(json!(true), "paths-only", format!("Tunnel {name} answers {host} only at {}; everything else gets {status}.", paths.join(", ")), through);
    }
    let note = certificate_note(&host, domain).map(|note| format!(" {note}")).unwrap_or_default();
    let mut more = through;
    more["service"] = json!(service);
    found(json!(true), "ready", format!("Everything at Cloudflare is right: {host} leads through tunnel {name} to {service}. If it shows 502, nothing answers there on the connector's computer.{note}"), more)
}

#[cfg(test)]
#[path = "address_tests.rs"]
mod tests;
