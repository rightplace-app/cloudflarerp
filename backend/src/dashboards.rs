//! The dashboards of a Cloudflare Resource (owner, 2026-12-28): the Overview, and any number a person or
//! an agent makes beside it. They are kept in the Resource's settings, so they are the same on
//! every device, and what an agent makes shows in the menu at once.
//!
//! A layout is the shared dashboard component's own form (`@rightplace/dashboard-layout`): rows, and in
//! a row a widget or a group of them. A widget's data is `{metric, filter?, title?}`.

use crate::cf;
use crate::filter::Filter;
use crate::{now, usage, R};
use rp_applet_guest::{Ctx, MethodError, OpError};
use serde_json::{json, Map, Value};

const KEY: &str = "dashboards";
pub const MAIN: &str = "main";
const MAIN_NAME: &str = "Overview";
const MOST_DASHBOARDS: usize = 30;
const MOST_METRICS: usize = 40;
const LONGEST_NAME: usize = 60;
const LONGEST_LAYOUT: usize = 64 * 1024;
const TRIES: usize = 4;
const DEFAULT_DAYS: u64 = 14;

const NUMBERS_IN_ROW: usize = 5;
const NUMBER_HEIGHT: u32 = 132;
const HEIGHT: u32 = 290;

const WEBSITE: &[&str] = &["requests", "visits", "failed", "cached", "dataSent", "traffic", "visitDays", "codeDays", "dataDays", "paths", "hosts", "countries", "codes", "devices", "browsers"];
const WORKER: &[&str] = &["workerRequests", "workerErrors", "workerDays", "workerErrorDays", "workers", "objectRequests"];
const BUCKET: &[&str] = &["stored", "buckets"];
const DATABASE: &[&str] = &["d1Read", "d1Written"];

fn metrics() -> Vec<Value> {
    serde_json::from_str(include_str!("metrics.json")).unwrap_or_default()
}

/// The filter fields that change what a section shows.
fn filters_of(section: &str) -> &'static [&'static str] {
    match section {
        "websites" | "audience" => &["websites", "hosts", "paths", "countries", "statuses", "devices"],
        "r2" => &["buckets"],
        "d1" => &["databases"],
        _ => &["workers"],
    }
}

/// `{metrics: [{id, title, shape, about, filters}]}`
pub fn list_metrics(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "metrics": metrics().iter().map(|one| json!({
        "id": one["id"], "title": one["title"], "shape": one["shape"], "about": one["about"], "filters": filters_of(one["section"].as_str().unwrap_or_default()),
    })).collect::<Vec<_>>() }))
}

// ── Layouts ──────────────────────────────────────────────────────────

/// Gives ids no other part of the layout has.
struct Ids(String, usize);
impl Ids {
    fn next(&mut self) -> String {
        self.1 += 1;
        format!("{}{}", self.0, self.1)
    }
}

fn row(ids: &mut Ids, height: u32, data: Vec<Value>, shares: Option<&[f64]>) -> Value {
    let mut items: Vec<Value> = data.into_iter().map(|data| json!({ "kind": "widget", "id": ids.next(), "data": data })).collect();
    let item = if items.len() == 1 {
        items.remove(0)
    } else {
        let shares = shares.map_or_else(|| vec![1.0; items.len()], <[f64]>::to_vec);
        json!({ "kind": "group", "id": ids.next(), "direction": "row", "items": items, "shares": shares })
    };
    json!({ "id": ids.next(), "height": height, "item": item })
}

/// Numbers first, five in a row; then what runs over the days, two in a row; then lists, three in a row.
fn arrange(ids: &mut Ids, data: Vec<Value>) -> Vec<Value> {
    let known = metrics();
    let shape = |data: &Value| known.iter().find(|one| one["id"] == data["metric"]).and_then(|one| one["shape"].as_str().map(str::to_owned)).unwrap_or_default();
    let mut rows = Vec::new();
    for (of, in_row, height) in [("number", NUMBERS_IN_ROW, NUMBER_HEIGHT), ("days", 2, HEIGHT), ("list", 3, HEIGHT)] {
        let some: Vec<Value> = data.iter().filter(|one| shape(one) == of).cloned().collect();
        // Four lists look better as two and two than as three and one.
        let in_row = if of == "list" && some.len() == 4 { 2 } else { in_row };
        for part in some.chunks(in_row) {
            rows.push(row(ids, height, part.to_vec(), None));
        }
    }
    rows
}

fn plain(ids: &[&str]) -> Vec<Value> {
    ids.iter().map(|id| json!({ "metric": id })).collect()
}

fn overview_rows() -> Vec<Value> {
    let ids = &mut Ids("m".into(), 0);
    vec![
        row(ids, NUMBER_HEIGHT, plain(&["requests", "visits", "failed", "workerRequests", "stored"]), None),
        row(ids, 300, plain(&["traffic", "sites"]), Some(&[1.5, 1.0])),
        row(ids, 296, plain(&["failing", "workerDays", "workers"]), Some(&[1.15, 1.0, 1.25])),
        row(ids, 250, plain(&["buckets", "d1Read", "objectErrors"]), Some(&[1.1, 1.0, 1.0])),
    ]
}

/// What fits a dashboard about these things when nobody said which metrics.
fn fitting(filter: &Filter) -> Vec<Value> {
    let mut ids: Vec<&str> = Vec::new();
    let websites = !(filter.websites.is_empty() && filter.hosts.is_empty() && filter.paths.is_empty() && filter.countries.is_empty() && filter.statuses.is_empty() && filter.devices.is_empty());
    for (wanted, some) in [(websites, WEBSITE), (!filter.workers.is_empty(), WORKER), (!filter.buckets.is_empty(), BUCKET), (!filter.databases.is_empty(), DATABASE)] {
        if wanted {
            ids.extend(some);
        }
    }
    if filter.websites.len() > 1 {
        ids.extend(["sites", "failing"]);
    }
    plain(&ids)
}

/// `"paths"` or `{metric, filter?, title?}`, as a widget's data.
fn widget_data(given: &Value) -> Result<Value, MethodError> {
    let id = given.as_str().or(given["metric"].as_str()).unwrap_or_default();
    if !metrics().iter().any(|one| one["id"] == id) {
        return Err(MethodError::new(format!("There is no metric \"{id}\". listMetrics names them. Nothing was saved.")));
    }
    let mut data = Map::from_iter([("metric".to_owned(), json!(id))]);
    if given.is_object() {
        if let Some(key) = given.as_object().into_iter().flatten().map(|(key, _)| key.as_str()).find(|key| !matches!(*key, "metric" | "filter" | "title")) {
            return Err(MethodError::new(format!("A metric takes metric, filter and title, not {key}. Nothing was saved.")));
        }
        let filter = read_filter(&given["filter"])?.to_json();
        if filter != json!({}) {
            data.insert("filter".into(), filter);
        }
        if let Some(title) = given["title"].as_str().map(str::trim).filter(|title| !title.is_empty()) {
            data.insert("title".into(), json!(name_of(title)?));
        }
    }
    Ok(Value::Object(data))
}

fn read_filter(value: &Value) -> Result<Filter, MethodError> {
    Filter::read(value).map_err(|wrong| MethodError::new(format!("{wrong} Nothing was saved.")))
}

fn name_of(given: &str) -> Result<String, MethodError> {
    let name: String = given.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > LONGEST_NAME || name.chars().any(char::is_control) {
        return Err(MethodError::new(format!("A name has 1 to {LONGEST_NAME} characters. Nothing was saved.")));
    }
    Ok(name)
}

// ── What is kept ─────────────────────────────────────────────────────

fn main_dashboard() -> Value {
    json!({ "id": MAIN, "name": MAIN_NAME, "days": DEFAULT_DAYS, "filter": {}, "rows": overview_rows() })
}

/// The Overview first; as RightPlace lays it out until somebody arranged it.
fn read(config: &Value) -> Vec<Value> {
    let mut found: Vec<Value> = config[KEY].as_array().into_iter().flatten().filter(|one| one["id"].is_string() && one["rows"].is_array()).cloned().collect();
    match found.iter().position(|one| one["id"] == MAIN) {
        Some(at) => found[..=at].rotate_right(1),
        None => found.insert(0, main_dashboard()),
    }
    found
}

pub fn named(ctx: &Ctx, resource_id: &str, id: &str) -> Option<Value> {
    read(&cf::get_resource_config(ctx, resource_id).ok()?).into_iter().find(|one| one["id"] == id)
}

/// Changes the list as it is now; when somebody else saved in between, once more on theirs.
fn write(ctx: &Ctx, resource_id: &str, change: impl Fn(&mut Vec<Value>) -> Result<Value, MethodError>) -> R {
    for _ in 0..TRIES {
        let current = ctx.op("resource.getConfigWithRevision", json!({ "resourceId": resource_id }))?;
        let mut all = read(&current["config"]);
        let answer = change(&mut all)?;
        match ctx.op("resource.compareAndSetConfig", json!({ "resourceId": resource_id, "expected": current["revision"], "partial": { KEY: all } })) {
            Ok(_) => return Ok(answer),
            Err(OpError { code, .. }) if code == "conflict" => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Err(MethodError::new("The dashboards were changed at the same time. Nothing was saved. Try again."))
}

fn resource_of(params: &Value) -> Result<String, MethodError> {
    params["resourceId"].as_str().filter(|id| !id.is_empty()).map(str::to_owned).ok_or_else(|| MethodError::new("resourceId is required"))
}

pub fn get_dashboards(ctx: &Ctx, params: Value) -> R {
    let config = cf::get_resource_config(ctx, &resource_of(&params)?)?;
    Ok(json!({ "dashboards": read(&config) }))
}

/// Whether this call takes a layout away that is there (an agent then asks first).
pub fn replaces(params: &Value) -> bool {
    params["dashboardId"].is_string() && ["metrics", "rows", "reset"].iter().any(|key| !params[*key].is_null())
}

/// Makes a dashboard, or changes the one `dashboardId` names. Only what is given changes.
pub fn save_dashboard(ctx: &Ctx, params: Value) -> R {
    let resource_id = resource_of(&params)?;
    let id = params["dashboardId"].as_str().map(str::to_owned);
    let name = params["name"].as_str().map(name_of).transpose()?;
    let days = match params["days"].as_u64() {
        Some(days) if (2..=30).contains(&days) => Some(days),
        None if params["days"].is_null() => None,
        _ => return Err(MethodError::new("days is 2 to 30. Nothing was saved.")),
    };
    let filter = if params["filter"].is_null() { None } else { Some(read_filter(&params["filter"])?) };
    let list = |key: &str| -> Result<Option<Vec<Value>>, MethodError> {
        match params[key].as_array() {
            None => Ok(None),
            Some(some) if some.len() > MOST_METRICS => Err(MethodError::new(format!("A dashboard takes {MOST_METRICS} metrics at most. Nothing was saved."))),
            Some(some) => some.iter().map(widget_data).collect::<Result<Vec<_>, _>>().map(Some),
        }
    };
    let (metrics, add) = (list("metrics")?, list("add")?);
    let rows = params["rows"].as_array().cloned();
    if rows.as_ref().is_some_and(|rows| json!(rows).to_string().len() > LONGEST_LAYOUT) {
        return Err(MethodError::new("This dashboard is too large to be kept. Nothing was saved."));
    }
    // A wrong name would give a dashboard of nothing.
    if let Some(filter) = filter.as_ref().filter(|filter| !filter.websites.is_empty()) {
        let account = usage::account_of(ctx, &resource_id)?;
        usage::chosen(&usage::zones(ctx, &resource_id, &account)?, filter)?;
    }
    // New ones never meet those of a layout that is there.
    let stamp = format!("{:x}", now() as u64);
    write(ctx, &resource_id, |all| {
        let at = match &id {
            Some(id) => all.iter().position(|one| one["id"] == id.as_str()).ok_or_else(|| MethodError::new(format!("There is no dashboard {id}. getDashboards names them.")))?,
            None => {
                let name = name.clone().ok_or_else(|| MethodError::new("A new dashboard needs a name."))?;
                if all.len() > MOST_DASHBOARDS {
                    return Err(MethodError::new(format!("{MOST_DASHBOARDS} dashboards are the most. Delete one first.")));
                }
                all.push(json!({ "id": format!("d{stamp}"), "name": name, "days": DEFAULT_DAYS, "filter": {}, "rows": [] }));
                all.len() - 1
            }
        };
        let ids = &mut Ids(format!("w{stamp}-"), 0);
        let one = &mut all[at];
        if let Some(name) = name.as_ref().filter(|_| one["id"] != MAIN) {
            one["name"] = json!(name);
        }
        if let Some(days) = days {
            one["days"] = json!(days);
        }
        if let Some(filter) = &filter {
            one["filter"] = filter.to_json();
        }
        if params["reset"] == true {
            one["rows"] = if one["id"] == MAIN { json!(overview_rows()) } else { json!(arrange(ids, fitting(&Filter::read(&one["filter"]).unwrap_or_default()))) };
        } else if let Some(rows) = &rows {
            one["rows"] = json!(rows);
        } else if let Some(metrics) = &metrics {
            one["rows"] = json!(arrange(ids, metrics.clone()));
        } else if id.is_none() {
            one["rows"] = json!(arrange(ids, filter.as_ref().map(fitting).unwrap_or_default()));
        }
        if let (Some(add), Some(rows)) = (&add, one["rows"].as_array_mut()) {
            rows.extend(arrange(ids, add.clone()));
        }
        Ok(json!({ "dashboard": one }))
    })
}

pub fn delete_dashboard(ctx: &Ctx, params: Value) -> R {
    let (resource_id, id) = (resource_of(&params)?, params["dashboardId"].as_str().unwrap_or_default().to_owned());
    if id == MAIN {
        return Err(MethodError::new("The Overview stays. saveDashboard with reset gives it back as it was."));
    }
    write(ctx, &resource_id, |all| {
        let before = all.len();
        all.retain(|one| one["id"] != id.as_str());
        if all.len() == before { Err(MethodError::new(format!("There is no dashboard {id}. getDashboards names them."))) } else { Ok(json!({ "deleted": id })) }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    /// The Resource's settings; `conflicts` writes meet a change of somebody else first.
    fn kept(first: Value, conflicts: usize) -> Rc<RefCell<Value>> {
        crate::TEST_NOW.with(|time| time.set(Some(255.0)));
        let config = Rc::new(RefCell::new(first));
        let (inside, left) = (config.clone(), RefCell::new(conflicts));
        set_op_handler(move |op, p| Ok(match op {
            "resource.getConfig" => inside.borrow().clone(),
            "resource.getConfigWithRevision" => json!({ "config": inside.borrow().clone(), "revision": 7 }),
            "resource.compareAndSetConfig" => {
                assert_eq!(p["expected"], 7);
                if *left.borrow() > 0 {
                    *left.borrow_mut() -= 1;
                    return Err(("conflict".into(), "changed".into()));
                }
                inside.borrow_mut()[KEY] = p["partial"][KEY].clone();
                json!({})
            }
            "cloudServers.connection" => json!({ "id": "conn", "selectedAccountId": "acc" }),
            "http.requestAuthed" => json!({ "status": 200, "ok": true, "headers": {}, "body": json!({ "success": true, "result": [{ "id": "z1", "name": "shop.test" }] }).to_string() }),
            other => panic!("unexpected {other}"),
        }));
        config
    }

    fn call(run: fn(&Ctx, Value) -> R, mut params: Value) -> Result<Value, String> {
        params["resourceId"] = json!("C1");
        run(&Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) }, params).map_err(|error| error.message)
    }

    /// The metrics of each row.
    fn shown(dashboard: &Value) -> Vec<Vec<String>> {
        let of = |item: &Value| item["data"]["metric"].as_str().unwrap().to_owned();
        dashboard["rows"].as_array().unwrap().iter().map(|row| row["item"]["items"].as_array().map_or_else(|| vec![of(&row["item"])], |items| items.iter().map(of).collect())).collect()
    }

    #[test]
    fn the_overview_is_there_from_the_beginning_and_stays() {
        kept(json!({ "defaultAccountId": "acc" }), 0);
        let all = call(get_dashboards, json!({})).unwrap();
        assert_eq!((&all["dashboards"][0]["id"], &all["dashboards"][0]["name"]), (&json!("main"), &json!("Overview")));
        assert_eq!(shown(&all["dashboards"][0])[0], ["requests", "visits", "failed", "workerRequests", "stored"]);
        assert!(call(delete_dashboard, json!({ "dashboardId": "main" })).unwrap_err().contains("stays"));
        // Its name is the menu's.
        assert_eq!(call(save_dashboard, json!({ "dashboardId": "main", "name": "Mine", "days": 7 })).unwrap()["dashboard"]["name"], "Overview");
    }

    #[test]
    fn a_dashboard_for_one_website_needs_only_its_name() {
        let config = kept(json!({}), 2);
        let made = call(save_dashboard, json!({ "name": "  Our   shop ", "filter": { "websites": ["Shop.test"] } })).unwrap()["dashboard"].clone();
        assert_eq!((&made["id"], &made["name"], &made["filter"], &made["days"]), (&json!("dff"), &json!("Our shop"), &json!({ "websites": ["shop.test"] }), &json!(14)));
        assert_eq!(shown(&made)[0], ["requests", "visits", "failed", "cached", "dataSent"]);
        assert_eq!(shown(&made)[1], ["traffic", "visitDays"]);
        assert_eq!(config.borrow()[KEY].as_array().unwrap().len(), 2);
        // Every id is there once.
        let text = made["rows"].to_string();
        let ids: Vec<&str> = text.split("\"id\":\"").skip(1).map(|part| part.split('"').next().unwrap()).collect();
        assert_eq!(ids.iter().collect::<std::collections::HashSet<_>>().len(), ids.len());
        assert!(call(save_dashboard, json!({ "name": "X", "filter": { "websites": ["www.shop.test"] } })).unwrap_err().contains("hosts"));
        assert_eq!(config.borrow()[KEY].as_array().unwrap().len(), 2, "nothing was kept of the wrong one");
    }

    #[test]
    fn metrics_are_laid_out_added_and_checked() {
        kept(json!({}), 0);
        let made = call(save_dashboard, json!({ "name": "API", "metrics": ["workers", { "metric": "workerDays", "filter": { "workers": ["api"] }, "title": "API by day" }, "workerRequests"] })).unwrap()["dashboard"].clone();
        assert_eq!(shown(&made), [["workerRequests"], ["workerDays"], ["workers"]]);
        assert_eq!(made["rows"][1]["item"]["data"], json!({ "metric": "workerDays", "filter": { "workers": ["api"] }, "title": "API by day" }));
        let more = call(save_dashboard, json!({ "dashboardId": made["id"], "add": ["paths"], "name": "API 2" })).unwrap()["dashboard"].clone();
        assert_eq!((shown(&more).len(), &more["name"]), (4, &json!("API 2")));
        for (wrong, says) in [(json!({ "name": "A", "metrics": ["nope"] }), "no metric"), (json!({ "metrics": [] }), "needs a name"), (json!({ "name": "A", "days": 90 }), "2 to 30"), (json!({ "dashboardId": "gone", "name": "A" }), "no dashboard gone"), (json!({ "name": "A", "metrics": [{ "metric": "paths", "filters": {} }] }), "not filters")] {
            assert!(call(save_dashboard, wrong.clone()).unwrap_err().contains(says), "{wrong}");
        }
        assert_eq!(call(delete_dashboard, json!({ "dashboardId": made["id"] })).unwrap(), json!({ "deleted": made["id"] }));
        assert_eq!(call(get_dashboards, json!({})).unwrap()["dashboards"].as_array().unwrap().len(), 1);
        assert!(call(delete_dashboard, json!({ "dashboardId": made["id"] })).is_err());
    }

    #[test]
    fn every_metric_a_layout_uses_is_on_the_list() {
        let known = metrics();
        assert_eq!(known.len(), 28);
        for id in [WEBSITE, WORKER, BUCKET, DATABASE].concat() {
            assert!(known.iter().any(|one| one["id"] == id), "{id}");
        }
        for one in &known {
            assert!(usage::SECTIONS.contains(&one["section"].as_str().unwrap()) && matches!(one["shape"].as_str(), Some("number" | "days" | "list")), "{one}");
        }
        assert!(replaces(&json!({ "dashboardId": "main", "metrics": [] })) && !replaces(&json!({ "dashboardId": "d1", "add": ["paths"] })) && !replaces(&json!({ "name": "A", "metrics": [] })));
    }
}
