//! What the account did, for the Overview's dashboard: one section a call, so that each part shows as
//! soon as it is there. It reads Cloudflare's GraphQL analytics and changes nothing.
//!
//! A connection without the permission to read statistics is no error here: the section then says
//! `{missing: true}` and the page tells the person what to do.

use crate::cf::{self, cf_api, op, Req, Thrown, T};
use crate::filter::{any_of, Filter};
use crate::{js, now, parse, Kind, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};

const DAY_MS: f64 = 86_400_000.0;
/// Cloudflare keeps the numbers of websites this long.
const WEBSITE_DAYS: usize = 31;
/// The most rows of one answer: a website and day each, at 31 days for 300 websites.
const MOST: usize = 10_000;
const TOP: usize = 10;

pub const SECTIONS: &[&str] = &["websites", "audience", "workers", "r2", "d1", "durableObjects"];

enum Stop {
    /// The connection may not read this.
    Missing,
    Failed(Thrown),
}

impl From<Thrown> for Stop {
    fn from(error: Thrown) -> Self {
        // Cloudflare says "Authentication error" with 403 where a permission is missing.
        if error.cf_status == Some(403.0) { Stop::Missing } else { Stop::Failed(error) }
    }
}

type S<V = Value> = Result<V, Stop>;

/// The days asked for, in Cloudflare's own (UTC), and the same number before them.
struct Span {
    days: Vec<String>,
    before: (String, String),
}

fn day(ms: f64) -> String {
    js::iso_string(ms).unwrap_or_default().chars().take(10).collect()
}

impl Span {
    fn new(count: usize) -> Self {
        let today = (now() / DAY_MS).floor() * DAY_MS;
        let ago = |days: usize| day(today - days as f64 * DAY_MS);
        Self { days: (0..count).rev().map(ago).collect(), before: (ago(count * 2 - 1), ago(count)) }
    }
    fn first(&self) -> &str {
        &self.days[0]
    }
    fn last(&self) -> &str {
        &self.days[self.days.len() - 1]
    }
    fn dates(&self) -> String {
        format!("date_geq:\"{}\",date_leq:\"{}\"", self.first(), self.last())
    }
    fn times(&self) -> String {
        format!("datetime_geq:\"{}T00:00:00Z\",datetime_leq:\"{}T23:59:59Z\"", self.first(), self.last())
    }
    fn times_before(&self) -> String {
        format!("datetime_geq:\"{}T00:00:00Z\",datetime_leq:\"{}T23:59:59Z\"", self.before.0, self.before.1)
    }
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.0)
}

fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

/// One question to GraphQL: `data.viewer`.
fn ask(ctx: &Ctx, resource_id: &str, query: String) -> S {
    let answer = op(ctx, "http.requestAuthed", json!({
        "resourceId": resource_id, "method": "POST", "path": "graphql",
        "body": js::stringify(&json!({ "query": query })), "headers": { "Content-Type": "application/json" },
        "appletId": crate::APPLET_ID, "manifestId": crate::APPLET_ID,
    }))?;
    let status = answer["status"].as_f64().unwrap_or(0.0);
    let body = cf::json_parse(Some(&answer["body"])).unwrap_or(Value::Null);
    let first = &body["errors"][0];
    if !first.is_null() || !(200.0..300.0).contains(&status) {
        let message = first["message"].as_str().unwrap_or("Cloudflare could not answer the statistics.");
        let lower = message.to_ascii_lowercase();
        if matches!(status as u16, 401 | 403) || first["extensions"]["code"] == "authz" || ["not authorized", "authentication error", "does not have access", "permission"].iter().any(|sign| lower.contains(sign)) {
            return Err(Stop::Missing);
        }
        return Err(Stop::Failed(Thrown::error(message)));
    }
    Ok(body["data"]["viewer"].clone())
}

fn ask_account(ctx: &Ctx, resource_id: &str, account: &str, inside: &str) -> S {
    Ok(ask(ctx, resource_id, format!("{{viewer{{accounts(filter:{{accountTag:\"{account}\"}}){{{inside}}}}}}}"))?["accounts"][0].clone())
}

/// A value for each day asked for, 0 where Cloudflare has none.
fn by_day(span: &Span, found: &Value, fields: &[&str]) -> Value {
    let mut sums: HashMap<&str, Vec<f64>> = HashMap::new();
    for row in rows(found) {
        let sum = sums.entry(row["dimensions"]["date"].as_str().unwrap_or_default()).or_insert_with(|| vec![0.0; fields.len()]);
        for (at, field) in fields.iter().enumerate() {
            sum[at] += number(&row["sum"][*field]);
        }
    }
    span.days.iter().map(|date| {
        let mut out = Map::from_iter([("date".to_owned(), json!(date))]);
        for (at, field) in fields.iter().enumerate() {
            out.insert((*field).to_owned(), json!(sums.get(date.as_str()).map_or(0.0, |sum| sum[at])));
        }
        Value::Object(out)
    }).collect()
}

fn total(days: &Value, field: &str) -> f64 {
    rows(days).map(|day| number(&day[field])).sum()
}

/// The account's websites: their ids and names.
pub fn zones(ctx: &Ctx, resource_id: &str, account: &str) -> T<Vec<(String, String)>> {
    let mut zones: Vec<(String, String)> = Vec::new();
    for page in 1..=20 {
        let req = Req { query: vec![("account.id".into(), account.into()), ("page".into(), page.to_string()), ("per_page".into(), "50".into())], ..Req::get("zones") };
        let found = cf_api(ctx, resource_id, &req)?.unwrap_or(Value::Null);
        let count = rows(&found).count();
        zones.extend(rows(&found).map(|zone| (js::string(Some(&zone["id"])), js::string(Some(&zone["name"])))));
        if count < 50 {
            break;
        }
    }
    Ok(zones)
}

/// The websites a filter names; a name that is none is an error with the way to ask for it.
pub fn chosen(zones: &[(String, String)], filter: &Filter) -> T<Vec<(String, String)>> {
    filter.websites.iter().map(|name| {
        zones.iter().find(|(_, known)| known.eq_ignore_ascii_case(name)).cloned().ok_or_else(|| {
            let parent = zones.iter().find(|(_, known)| name.ends_with(&format!(".{known}")));
            Thrown::error(match parent {
                Some((_, website)) => format!("{name} is an address of the website {website}. Use websites [\"{website}\"] and hosts [\"{name}\"]."),
                None => format!("This Cloudflare account has no website {name}."),
            })
        })
    }).collect()
}

/// The detailed table also counts what Cloudflare asks itself (a Worker's look into the cache, early hints), nearly a
/// third of all in one account. Only what came from outside is a request to a website, as the other table has it.
const FROM_OUTSIDE: &str = ",requestSource:\"eyeball\"";

/// Cloudflare's two tables of requests name the same numbers differently.
fn requests_of(row: &Value) -> f64 {
    if row["count"].is_null() { number(&row["sum"]["requests"]) } else { number(&row["count"]) }
}
fn bytes_of(row: &Value) -> f64 {
    number(&row["sum"]["edgeResponseBytes"]) + number(&row["sum"]["bytes"])
}

fn websites(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    let all = zones(ctx, resource_id, account)?;
    let zones = if filter.websites.is_empty() { all } else { chosen(&all, filter)? };
    let ids: Vec<String> = if filter.websites.is_empty() { vec![] } else { zones.iter().map(|(id, _)| id.clone()).collect() };
    let names: HashMap<&str, &str> = zones.iter().map(|(id, name)| (id.as_str(), name.as_str())).collect();
    // The account's own numbers and not those of each website, which need one more permission.
    let (table, fields) = if filter.is_detailed() { ("httpRequestsAdaptiveGroups", "count sum{visits edgeResponseBytes}") } else { ("httpRequestsOverviewAdaptiveGroups", "sum{requests bytes visits}") };
    let outside = if filter.is_detailed() { FROM_OUTSIDE } else { "" };
    let only = format!("{outside}{}", filter.requests(&ids, None));
    let compares = span.days.len() * 2 <= WEBSITE_DAYS;
    let before = if compares { format!(" before:{table}(limit:{MOST},filter:{{{}{only}}}){{dimensions{{zoneTag}} {fields}}}", span.times_before()) } else { String::new() };
    let found = ask_account(ctx, resource_id, account, &format!(
        "days:{table}(limit:{MOST},filter:{{{}{only}}}){{dimensions{{date zoneTag}} {fields}}} fails:{table}(limit:{MOST},filter:{{{}{}}}){{dimensions{{zoneTag edgeResponseStatus}} {fields}}}{before}",
        span.times(), span.times(), format!("{outside}{}", filter.requests(&ids, Some("edgeResponseStatus_geq:500")))))?;
    // Traffic that belongs to none of the account's websites, such as workers.dev, is left out.
    let site_of = |row: &Value| row["dimensions"]["zoneTag"].as_str().and_then(|id| names.get(id)).copied();

    #[derive(Default, Clone)]
    struct Sum {
        requests: f64,
        visits: f64,
        bytes: f64,
    }
    impl Sum {
        fn add(&mut self, row: &Value) {
            self.requests += requests_of(row);
            self.visits += number(&row["sum"]["visits"]);
            self.bytes += bytes_of(row);
        }
    }
    let mut sites: BTreeMap<&str, (Sum, BTreeMap<u64, f64>)> = names.values().map(|name| (*name, Default::default())).collect();
    let mut days = vec![(Sum::default(), Map::new()); span.days.len()];
    for row in rows(&found["days"]) {
        let Some(name) = site_of(row) else { continue };
        sites.entry(name).or_default().0.add(row);
        if let Some(at) = span.days.iter().position(|date| row["dimensions"]["date"] == date.as_str()) {
            days[at].0.add(row);
            days[at].1.insert(name.to_owned(), json!(requests_of(row)));
        }
    }
    for row in rows(&found["fails"]) {
        let (Some(name), Some(code)) = (site_of(row), row["dimensions"]["edgeResponseStatus"].as_u64()) else { continue };
        *sites.entry(name).or_default().1.entry(code).or_default() += requests_of(row);
    }
    let a_day = |sum: f64| (sum / span.days.len() as f64).round();
    let mut earlier = Sum::default();
    rows(&found["before"]).filter(|row| site_of(row).is_some()).for_each(|row| earlier.add(row));
    let before = if compares { json!({ "requests": earlier.requests, "visits": a_day(earlier.visits), "bytes": earlier.bytes }) } else { Value::Null };
    let visits = a_day(sites.values().map(|(sum, _)| sum.visits).sum());
    let mut sites: Vec<Value> = sites.into_iter().map(|(name, (sum, codes))| {
        let mostly = codes.iter().max_by(|a, b| a.1.total_cmp(b.1)).map(|(code, _)| *code);
        json!({ "name": name, "requests": sum.requests, "visits": a_day(sum.visits), "bytes": sum.bytes, "failed": codes.values().sum::<f64>(), "mostly": mostly })
    }).collect();
    sites.sort_by(|a, b| number(&b["requests"]).total_cmp(&number(&a["requests"])));
    let sum = |field: &str| sites.iter().map(|site| number(&site[field])).sum::<f64>();
    Ok(json!({
        "websites": zones.len(), "requests": sum("requests"), "failed": sum("failed"), "bytes": sum("bytes"), "visits": visits, "before": before,
        "days": span.days.iter().zip(&days).map(|(date, (sum, sites))| json!({ "date": date, "requests": sum.requests, "visits": sum.visits, "bytes": sum.bytes, "sites": sites })).collect::<Vec<_>>(),
        "sites": sites,
    }))
}

/// Who asked for what: the busiest paths, addresses, countries and so on, and how it was answered.
fn audience(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    const LISTS: &[(&str, &str)] = &[("paths", "clientRequestPath"), ("hosts", "clientRequestHTTPHost"), ("countries", "clientCountryName"), ("codes", "edgeResponseStatus"), ("devices", "clientDeviceType"), ("browsers", "userAgentBrowser"), ("cache", "cacheStatus")];
    // The account's websites and nothing else, as `websites` counts them.
    let all = zones(ctx, resource_id, account)?;
    let ids: Vec<String> = if filter.websites.is_empty() { all } else { chosen(&all, filter)? }.into_iter().map(|(id, _)| id).collect();
    let only = format!("filter:{{{}{FROM_OUTSIDE}{}}}", span.times(), filter.requests(&ids, None));
    let lists: String = LISTS.iter().map(|(name, field)| format!("{name}:httpRequestsAdaptiveGroups(limit:{TOP},orderBy:[count_DESC],{only}){{count dimensions{{{field}}} sum{{visits}}}} ")).collect();
    let found = ask_account(ctx, resource_id, account, &format!("{lists}days:httpRequestsAdaptiveGroups(limit:{MOST},{only}){{count dimensions{{date edgeResponseStatus}}}}"))?;
    let classes = ["fine", "moved", "refused", "failed"];
    let mut days = vec![[0.0; 4]; span.days.len()];
    for row in rows(&found["days"]) {
        let class = row["dimensions"]["edgeResponseStatus"].as_u64().unwrap_or(0) / 100;
        let Some(at) = span.days.iter().position(|date| row["dimensions"]["date"] == date.as_str()) else { continue };
        // 1xx counts as fine: the request went on.
        days[at][class.clamp(2, 5) as usize - 2] += requests_of(row);
    }
    let requests = days.iter().flatten().sum::<f64>();
    let mut out = Map::from_iter([("requests".to_owned(), json!(requests))]);
    for (name, field) in LISTS {
        out.insert((*name).to_owned(), rows(&found[*name]).map(|row| {
            let of = &row["dimensions"][*field];
            json!({ "name": of.as_str().map_or_else(|| of.to_string(), str::to_owned), "requests": requests_of(row), "visits": row["sum"]["visits"] })
        }).collect());
    }
    let cached = rows(&out["cache"]).filter(|row| ["hit", "stale", "revalidated", "updating"].iter().any(|state| row["name"] == *state)).map(|row| number(&row["requests"])).sum::<f64>();
    out.insert("cached".into(), json!(cached));
    out.insert("days".into(), span.days.iter().zip(&days).map(|(date, counts)| {
        let mut day = Map::from_iter([("date".to_owned(), json!(date))]);
        day.extend(classes.iter().zip(counts).map(|(class, count)| ((*class).to_owned(), json!(count))));
        Value::Object(day)
    }).collect());
    Ok(Value::Object(out))
}

fn workers(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    let only = any_of("scriptName", &filter.workers);
    let found = ask_account(ctx, resource_id, account, &format!(
        "days:workersInvocationsAdaptive(limit:1000,filter:{{{0}{only}}}){{dimensions{{date}} sum{{requests errors}}}} names:workersInvocationsAdaptive(limit:{TOP},orderBy:[sum_requests_DESC],filter:{{{0}{only}}}){{dimensions{{scriptName}} sum{{requests errors}} quantiles{{cpuTimeP50}}}} before:workersInvocationsAdaptive(limit:1000,filter:{{{1}{only}}}){{dimensions{{date}} sum{{requests errors}}}}",
        span.times(), span.times_before()))?;
    let days = by_day(span, &found["days"], &["requests", "errors"]);
    let names: Vec<Value> = rows(&found["names"]).map(|row| json!({
        "name": row["dimensions"]["scriptName"], "requests": row["sum"]["requests"], "errors": row["sum"]["errors"],
        // Microseconds at Cloudflare.
        "cpuMs": number(&row["quantiles"]["cpuTimeP50"]) / 1000.0,
    })).collect();
    Ok(json!({ "requests": total(&days, "requests"), "errors": total(&days, "errors"), "days": days, "workers": names, "before": { "requests": rows(&found["before"]).map(|row| number(&row["sum"]["requests"])).sum::<f64>(), "errors": rows(&found["before"]).map(|row| number(&row["sum"]["errors"])).sum::<f64>() } }))
}

/// What the buckets hold now, by the newest day Cloudflare has for each, and in all at the first day.
fn r2(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    let only = any_of("bucketName", &filter.buckets);
    let yesterday = &span.days[span.days.len().saturating_sub(2)];
    let storage = |from: &str, to: &str| format!("r2StorageAdaptiveGroups(limit:5000,orderBy:[date_DESC],filter:{{date_geq:\"{from}\",date_leq:\"{to}\"{only}}}){{dimensions{{date bucketName}} max{{payloadSize metadataSize objectCount}}}}");
    let found = match ask_account(ctx, resource_id, account, &format!("now:{} before:{}", storage(yesterday, span.last()), storage(span.first(), span.first()))) {
        Err(Stop::Missing) if filter.buckets.is_empty() => return r2_without_statistics(ctx, resource_id, account),
        found => found?,
    };
    let bytes = |row: &Value| number(&row["max"]["payloadSize"]) + number(&row["max"]["metadataSize"]);
    let mut buckets: BTreeMap<String, Value> = BTreeMap::new();
    for row in rows(&found["now"]) {
        // Newest first.
        buckets.entry(js::string(Some(&row["dimensions"]["bucketName"]))).or_insert_with_key(|name| json!({ "name": name, "bytes": bytes(row), "files": row["max"]["objectCount"] }));
    }
    let mut buckets: Vec<Value> = buckets.into_values().collect();
    buckets.sort_by(|a, b| number(&b["bytes"]).total_cmp(&number(&a["bytes"])));
    let first = rows(&found["before"]).map(bytes).sum::<f64>();
    Ok(json!({ "bytes": buckets.iter().map(|one| number(&one["bytes"])).sum::<f64>(), "count": buckets.len(), "buckets": buckets.into_iter().take(TOP).collect::<Vec<_>>(), "before": { "bytes": first } }))
}

/// The permission for R2 alone gives the sum of all buckets.
fn r2_without_statistics(ctx: &Ctx, resource_id: &str, account: &str) -> S {
    let found = cf_api(ctx, resource_id, &Req::get(format!("accounts/{account}/r2/metrics")))?.unwrap_or(Value::Null);
    let mut bytes = 0.0;
    for class in ["standard", "infrequentAccess"] {
        for state in ["published", "uploaded"] {
            let part = &found[class][state];
            bytes += number(&part["payloadSize"]) + number(&part["metadataSize"]);
        }
    }
    Ok(json!({ "bytes": bytes }))
}

/// Cloudflare counts by the id of a database; the person knows its name.
fn database_ids(ctx: &Ctx, resource_id: &str, account: &str, names: &[String]) -> S<Vec<String>> {
    names.iter().map(|name| {
        let found = cf_api(ctx, resource_id, &Req { query: vec![("name".into(), name.clone()), ("per_page".into(), "100".into())], ..Req::get(format!("accounts/{account}/d1/database")) })?.unwrap_or(Value::Null);
        let id = rows(&found).find(|one| one["name"] == name.as_str()).and_then(|one| one["uuid"].as_str().map(str::to_owned));
        id.ok_or_else(|| Stop::Failed(Thrown::error(format!("This Cloudflare account has no D1 database {name}."))))
    }).collect()
}

fn d1(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    let only = any_of("databaseId", &database_ids(ctx, resource_id, account, &filter.databases)?);
    let found = ask_account(ctx, resource_id, account, &format!("days:d1AnalyticsAdaptiveGroups(limit:1000,filter:{{{}{only}}}){{dimensions{{date}} sum{{rowsRead rowsWritten}}}}", span.dates()))?;
    Ok(json!({ "days": by_day(span, &found["days"], &["rowsRead", "rowsWritten"]) }))
}

fn durable_objects(ctx: &Ctx, resource_id: &str, account: &str, span: &Span, filter: &Filter) -> S {
    let only = any_of("scriptName", &filter.workers);
    let found = ask_account(ctx, resource_id, account, &format!("days:durableObjectsInvocationsAdaptiveGroups(limit:1000,filter:{{{}{only}}}){{dimensions{{date}} sum{{requests errors}}}}", span.dates()))?;
    Ok(json!({ "days": by_day(span, &found["days"], &["requests", "errors"]) }))
}

pub fn account_of(ctx: &Ctx, resource_id: &str) -> T<String> {
    let connection = op(ctx, "cloudServers.connection", json!({ "resourceId": resource_id }))?;
    let id = connection["selectedAccountId"].as_str().unwrap_or_default();
    // It goes into the question as it is.
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(Thrown::error("No Cloudflare account is selected."));
    }
    Ok(id.to_owned())
}

pub fn get_usage(ctx: &Ctx, params: Value) -> R {
    let p = parse(&params, &[("resourceId", Kind::Str, true), ("section", Kind::Enum(SECTIONS), true), ("days", Kind::Unknown, false), ("filter", Kind::Unknown, false)])?;
    let filter = Filter::read(p.get("filter").unwrap_or(&Value::Null)).map_err(MethodError::new)?;
    let days = match p.get("days").filter(|days| !days.is_null()) {
        None => 14,
        Some(days) => days.as_u64().filter(|days| (2..=30).contains(days)).ok_or_else(|| MethodError::new("days is 2 to 30"))? as usize,
    };
    let resource_id = p["resourceId"].as_str().unwrap_or_default();
    let (account, span) = (account_of(ctx, resource_id)?, Span::new(days));
    let read = match p["section"].as_str().unwrap_or_default() {
        "websites" => websites,
        "audience" => audience,
        "workers" => workers,
        "r2" => r2,
        "d1" => d1,
        _ => durable_objects,
    };
    match read(ctx, resource_id, &account, &span, &filter) {
        Ok(found) => Ok(found),
        Err(Stop::Missing) => Ok(json!({ "missing": true })),
        Err(Stop::Failed(error)) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    /// 2026-12-28, 10:00 UTC.
    const NOW: f64 = 1_798_452_000_000.0;

    /// Cloudflare: `rest` by path, and what GraphQL answers. Gives back the questions.
    fn cloudflare(rest: &'static [(&'static str, Value)], graph: impl Fn(&str) -> (u16, Value) + 'static) -> Rc<RefCell<Vec<String>>> {
        crate::TEST_NOW.with(|time| time.set(Some(NOW)));
        let asked: Rc<RefCell<Vec<String>>> = Default::default();
        let log = asked.clone();
        set_op_handler(move |op, p| Ok(match op {
            "cloudServers.connection" => json!({ "id": "conn", "selectedAccountId": "acc" }),
            "http.requestAuthed" if p["path"] == "graphql" => {
                let query = cf::json_parse(Some(&p["body"])).unwrap()["query"].as_str().unwrap().to_owned();
                assert_eq!((p["method"].as_str(), query.starts_with("{viewer{")), (Some("POST"), true), "it only reads: {query}");
                let (status, body) = graph(&query);
                log.borrow_mut().push(query);
                json!({ "status": status, "ok": status == 200, "headers": {}, "body": body.to_string() })
            }
            "http.requestAuthed" => {
                let path = p["path"].as_str().unwrap();
                let found = rest.iter().find(|(start, _)| path.starts_with(start)).map(|(_, value)| value.clone());
                match found {
                    Some(result) => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": result }).to_string() }),
                    None => json!({ "status": 403, "ok": false, "headers": {}, "body": json!({ "success": false, "errors": [{ "message": "Authentication error" }] }).to_string() }),
                }
            }
            other => panic!("unexpected {other}"),
        }));
        asked
    }

    fn read(section: &str, days: u64) -> Value {
        let ctx = Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) };
        get_usage(&ctx, json!({ "resourceId": "C1", "section": section, "days": days })).unwrap()
    }

    fn leaked(rest: Vec<(&'static str, Value)>) -> &'static [(&'static str, Value)] {
        Box::leak(rest.into_boxed_slice())
    }

    #[test]
    fn websites_are_added_up_and_the_failing_ones_say_why() {
        let zones = || leaked(vec![("zones", json!([{ "id": "z1", "name": "shop.test" }, { "id": "z2", "name": "blog.test" }, { "id": "z3", "name": "quiet.test" }]))]);
        let answer = |_: &str| {
            let day = |date: &str, zone: &str, requests: u64, visits: u64| json!({ "dimensions": { "date": date, "zoneTag": zone }, "sum": { "requests": requests, "bytes": requests, "visits": visits } });
            let fail = |zone: &str, code: u64, requests: u64| json!({ "dimensions": { "zoneTag": zone, "edgeResponseStatus": code }, "sum": { "requests": requests } });
            (200, json!({ "data": { "viewer": { "accounts": [{
                "days": [day("2026-12-28", "z2", 10, 3), day("2026-12-27", "z1", 100, 9), day("2026-12-28", "z1", 40, 5), day("2026-12-28", "workers.dev", 999, 999)],
                "fails": [fail("z1", 521, 30), fail("z1", 500, 2), fail("workers.dev", 500, 9)],
                "before": [{ "dimensions": { "zoneTag": "z1" }, "sum": { "requests": 70, "visits": 4 } }, { "dimensions": { "zoneTag": "workers.dev" }, "sum": { "requests": 5, "visits": 5 } }],
            }] } }, "errors": null }))
        };
        let asked = cloudflare(zones(), answer);
        let found = read("websites", 2);
        assert_eq!((&found["websites"], &found["requests"], &found["failed"], &found["visits"]), (&json!(3), &json!(150.0), &json!(32.0), &json!(9.0)));
        assert_eq!(found["before"], json!({ "requests": 70.0, "visits": 2.0, "bytes": 0.0 }));
        assert_eq!(found["sites"][0], json!({ "name": "shop.test", "requests": 140.0, "visits": 7.0, "bytes": 140.0, "failed": 32.0, "mostly": 521 }));
        assert!(found["sites"][1]["mostly"].is_null());
        assert_eq!(found["sites"][2]["requests"], 0.0);
        assert_eq!(found["days"], json!([{ "date": "2026-12-27", "requests": 100.0, "visits": 9.0, "bytes": 100.0, "sites": { "shop.test": 100.0 } }, { "date": "2026-12-28", "requests": 50.0, "visits": 8.0, "bytes": 50.0, "sites": { "blog.test": 10.0, "shop.test": 40.0 } }]));
        assert!(asked.borrow()[0].contains("2026-12-27T00:00:00Z") && asked.borrow()[0].contains("datetime_geq:\"2026-12-25T00:00:00Z\",datetime_leq:\"2026-12-26T23:59:59Z\""));
        // Cloudflare refuses the whole question when it asks for more than 32 days back.
        let asked = cloudflare(zones(), answer);
        assert!(read("websites", 30)["before"].is_null());
        assert!(!asked.borrow()[0].contains("before:"));
    }

    fn read_with(section: &str, filter: Value) -> Result<Value, String> {
        let ctx = Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) };
        get_usage(&ctx, json!({ "resourceId": "C1", "section": section, "days": 2, "filter": filter })).map_err(|error| error.message)
    }

    #[test]
    fn a_filter_goes_into_the_question_by_the_ids_cloudflare_knows() {
        let zones = || leaked(vec![("zones", json!([{ "id": "z1", "name": "shop.test" }])), ("accounts/acc/d1/database", json!([{ "uuid": "d1", "name": "crm" }]))]);
        let nothing = |_: &str| (200, json!({ "data": { "viewer": { "accounts": [{}] } } }));
        let asked = cloudflare(zones(), nothing);
        assert_eq!(read_with("websites", json!({ "websites": ["shop.test"] })).unwrap()["sites"][0]["name"], "shop.test");
        read_with("websites", json!({ "websites": ["shop.test"], "paths": ["/blog"] })).unwrap();
        read_with("workers", json!({ "workers": ["api"] })).unwrap();
        read_with("r2", json!({ "buckets": ["media"] })).unwrap();
        read_with("d1", json!({ "databases": ["crm"] })).unwrap();
        read_with("durableObjects", json!({ "workers": ["api"] })).unwrap();
        let asked = asked.borrow();
        assert!(asked[0].contains("httpRequestsOverviewAdaptiveGroups") && asked[0].matches("zoneTag_in:[\"z1\"]").count() == 3, "{}", asked[0]);
        assert!(!asked[0].contains("eyeball") && asked[1].matches("requestSource:\"eyeball\"").count() == 3);
        assert!(asked[1].contains("httpRequestsAdaptiveGroups") && asked[1].matches("clientRequestPath_like:\"/blog%\"").count() == 3, "{}", asked[1]);
        for (at, part, times) in [(2, "scriptName_in:[\"api\"]", 3), (3, "bucketName_in:[\"media\"]", 2), (4, "databaseId_in:[\"d1\"]", 1), (5, "scriptName_in:[\"api\"]", 1)] {
            assert_eq!(asked[at].matches(part).count(), times, "{}", asked[at]);
        }
        assert!(read_with("websites", json!({ "websites": ["other.test"] })).unwrap_err().contains("no website other.test"));
        assert!(read_with("audience", json!({ "websites": ["www.shop.test"] })).unwrap_err().contains("hosts [\"www.shop.test\"]"));
        assert!(read_with("d1", json!({ "databases": ["none"] })).unwrap_err().contains("no D1 database none"));
        assert!(read_with("workers", json!({ "worker": ["api"] })).unwrap_err().contains("filter has no worker"));
    }

    #[test]
    fn the_audience_is_listed_and_its_answers_are_sorted_by_day() {
        let asked = cloudflare(leaked(vec![("zones", json!([{ "id": "z1", "name": "shop.test" }]))]), |_| {
            let row = |field: &str, value: Value, count: u64| json!({ "count": count, "dimensions": { field: value }, "sum": { "visits": 1 } });
            (200, json!({ "data": { "viewer": { "accounts": [{
                "paths": [row("clientRequestPath", json!("/a"), 5)], "codes": [row("edgeResponseStatus", json!(404), 3)],
                "cache": [row("cacheStatus", json!("hit"), 4), row("cacheStatus", json!("dynamic"), 6)],
                "days": [{ "count": 7, "dimensions": { "date": "2026-12-28", "edgeResponseStatus": 200 } }, { "count": 2, "dimensions": { "date": "2026-12-28", "edgeResponseStatus": 404 } }, { "count": 1, "dimensions": { "date": "2026-12-27", "edgeResponseStatus": 503 } }],
            }] } } }))
        });
        let found = read("audience", 2);
        // Seven lists and the days, all of requests from outside to the account's own websites.
        assert_eq!(asked.borrow()[0].matches(",requestSource:\"eyeball\",zoneTag_in:[\"z1\"]").count(), 8);
        assert_eq!((&found["requests"], &found["cached"]), (&json!(10.0), &json!(4.0)));
        assert_eq!((&found["paths"], &found["codes"][0]["name"]), (&json!([{ "name": "/a", "requests": 5.0, "visits": 1 }]), &json!("404")));
        assert_eq!(found["days"], json!([{ "date": "2026-12-27", "fine": 0.0, "moved": 0.0, "refused": 0.0, "failed": 1.0 }, { "date": "2026-12-28", "fine": 7.0, "moved": 0.0, "refused": 2.0, "failed": 0.0 }]));
    }

    #[test]
    fn a_day_without_calls_is_nothing_and_not_left_out() {
        cloudflare(&[], |_| (200, json!({ "data": { "viewer": { "accounts": [{
            "days": [{ "dimensions": { "date": "2026-12-28" }, "sum": { "requests": 8, "errors": 1 } }],
            "names": [{ "dimensions": { "scriptName": "api" }, "sum": { "requests": 8, "errors": 1 }, "quantiles": { "cpuTimeP50": 4595 } }],
            "before": [{ "dimensions": { "date": "2026-12-25" }, "sum": { "requests": 4 } }],
        }] } } })));
        let found = read("workers", 3);
        assert_eq!(found["days"], json!([{ "date": "2026-12-26", "requests": 0.0, "errors": 0.0 }, { "date": "2026-12-27", "requests": 0.0, "errors": 0.0 }, { "date": "2026-12-28", "requests": 8.0, "errors": 1.0 }]));
        assert_eq!((&found["workers"][0]["cpuMs"], &found["before"]["requests"]), (&json!(4.595), &json!(4.0)));
    }

    #[test]
    fn buckets_show_their_newest_day_largest_first() {
        let row = |date: &str, name: &str, bytes: u64| json!({ "dimensions": { "date": date, "bucketName": name }, "max": { "payloadSize": bytes, "metadataSize": 1, "objectCount": 2 } });
        let answer = json!({ "data": { "viewer": { "accounts": [{ "now": [row("2026-12-28", "a", 9), row("2026-12-28", "b", 99), row("2026-12-27", "a", 5000)], "before": [row("2026-12-15", "a", 1)] }] } } });
        cloudflare(&[], move |_| (200, answer.clone()));
        let found = read("r2", 14);
        assert_eq!((&found["bytes"], &found["count"], &found["before"]["bytes"]), (&json!(110.0), &json!(2), &json!(2.0)));
        assert_eq!(found["buckets"], json!([{ "name": "b", "bytes": 100.0, "files": 2 }, { "name": "a", "bytes": 10.0, "files": 2 }]));
    }

    #[test]
    fn without_the_permission_it_says_so_and_another_failure_stays_one() {
        let refused = |_: &str| (200, json!({ "data": null, "errors": [{ "message": "not authorized for that account", "extensions": { "code": "authz" } }] }));
        cloudflare(&[], refused);
        for section in ["workers", "d1", "durableObjects", "websites", "audience", "r2"] {
            assert_eq!(read(section, 14), json!({ "missing": true }), "{section}");
        }
        // The permission for R2 alone still gives the sum.
        cloudflare(leaked(vec![("accounts/acc/r2/metrics", json!({ "standard": { "published": { "payloadSize": 10, "metadataSize": 2, "objects": 3 } } }))]), refused);
        assert_eq!(read("r2", 14), json!({ "bytes": 12.0 }));
        cloudflare(&[], |_| (200, json!({ "data": null, "errors": [{ "message": "query time range is too large" }] })));
        let ctx = Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) };
        assert!(get_usage(&ctx, json!({ "resourceId": "C1", "section": "d1" })).unwrap_err().message.contains("too large"));
        for days in [json!(1), json!(31), json!("14")] {
            assert!(get_usage(&ctx, json!({ "resourceId": "C1", "section": "d1", "days": days })).is_err());
        }
    }
}
