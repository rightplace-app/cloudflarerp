//! What an agent's call would change, told to the person before it runs.
//!
//! The methods that delete or change something at Cloudflare carry `approval: "ask"` in the
//! manifests of this Applet and its members. RightPlace then asks [`check`] about a call of an
//! agent, shows the person the answer, and runs the stored call once after their yes (SDK
//! `API.md`, "Actions that need the person's yes"). The person's own work on the pages is never
//! asked about: RightPlace does not call this then.
//!
//! The check only reads. It asks Cloudflare what is there now, so that the person sees names
//! instead of ids, and so that a call approved for one state does not run in another (`state`).

use crate::cf::{self, cf_api, Req};
use crate::js;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

/// RightPlace shows at most 100 lines of 300 characters.
const LINES: usize = 100;
const LINE: usize = 270;
const TITLE: usize = 190;
/// RightPlace waits 20 seconds for the check. A read that takes longer counts as unread, so that the
/// person sees this question and not the raw call.
const ONE_READ_MS: u32 = 4_000;
const ALL_READS_MS: f64 = 12_000.0;
const LIVE: &str = "This can break live traffic.";
const FOR_GOOD: &str = "This cannot be undone.";

struct Ask {
    /// What a lasting yes covers (an agent's hour, another Applet's standing yes): the same key only.
    action: String,
    /// The same in words.
    label: String,
    title: String,
    items: Vec<String>,
    /// Only for what cannot be taken back, stops or redirects something live, or changes who gets in:
    /// RightPlace opens its window by itself for a request with a warning (owner, 2026-12-24).
    warning: Option<String>,
    /// What is there now.
    seen: Value,
    /// Set when "for one hour" may be offered: what the agent could then do without asking.
    hour: Option<&'static str>,
}

/// Why no question is put to the person.
enum No {
    /// Nothing is deleted or changed by this call.
    Run,
    Refuse(String),
}

type Q<V = Ask> = Result<V, No>;

fn refuse<V>(reason: impl Into<String>) -> Q<V> {
    Err(No::Refuse(reason.into()))
}

/// What Cloudflare has now, or that it could not be read.
enum Now {
    Is(Value),
    Unread,
}

impl Now {
    fn value(&self) -> &Value {
        match self {
            Now::Is(value) => value,
            Now::Unread => &Value::Null,
        }
    }
    fn unread(&self) -> bool {
        matches!(self, Now::Unread)
    }
    /// `value[key]`, or the id the call gave when nothing could be read.
    fn name(&self, key: &str, id: &str) -> String {
        self.value()[key].as_str().filter(|name| !name.is_empty()).unwrap_or(id).to_owned()
    }
}

/// Nothing differs from what is there. Of what could not be read nobody can say that.
fn something(items: &[String], now: &Now) -> Q<()> {
    if items.is_empty() && !now.unread() { Err(No::Run) } else { Ok(()) }
}

struct Zone {
    id: String,
    /// `None` when it could not be read: then nothing can be said about names in it.
    name: Option<String>,
}

impl Zone {
    fn shown(&self) -> &str {
        self.name.as_deref().unwrap_or(&self.id)
    }
}

struct Call<'a> {
    ctx: &'a Ctx,
    resource_id: &'a str,
    params: &'a Value,
    /// The connection and its selected account.
    server: Value,
    began: f64,
}

impl Call<'_> {
    fn text(&self, key: &str) -> Q<&str> {
        self.params[key].as_str().filter(|text| !text.is_empty()).map_or_else(|| refuse(format!("{key} is required")), Ok)
    }

    /// An id as Cloudflare gives it. Anything else could name something other than what is shown.
    fn id(&self, key: &str) -> Q<&str> {
        let id = self.text(key)?;
        if id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
            return Ok(id);
        }
        refuse(format!("{key} is not an id of Cloudflare"))
    }

    fn account(&self) -> Q<&str> {
        self.server["selectedAccountId"].as_str().filter(|id| !id.is_empty()).map_or_else(|| refuse("No Cloudflare account is selected."), Ok)
    }

    /// An account by the name the Applet knows it by, else by its id.
    fn account_name(&self, id: &str) -> String {
        let config = cf::get_resource_config(self.ctx, self.resource_id).unwrap_or_default();
        let name = config["accounts"].as_array().into_iter().flatten().find(|one| one["id"] == id).and_then(|one| one["name"].as_str().map(str::to_owned));
        name.unwrap_or_else(|| id.to_owned())
    }

    /// Reads one thing. One that is not there cannot be changed, so nobody is asked about it.
    fn read(&self, path: String, what: &str) -> Q<Now> {
        match self.fetch(Req::get(path)) {
            Ok(value) => Ok(Now::Is(value)),
            Err(error) if error.cf_status == Some(404.0) => refuse(format!("There is no such {what}. Nothing was changed.")),
            Err(_) => Ok(Now::Unread),
        }
    }

    fn read_in_account(&self, path: &str, what: &str) -> Q<Now> {
        self.read(format!("accounts/{}/{path}", self.account()?), what)
    }

    fn fetch(&self, req: Req) -> cf::T {
        if crate::now() - self.began > ALL_READS_MS {
            return Err(cf::Thrown::error("no time left"));
        }
        Ok(cf_api(self.ctx, self.resource_id, &Req { at_most: Some(ONE_READ_MS), ..req })?.unwrap_or(Value::Null))
    }

    fn zone(&self) -> Q<Zone> {
        let id = self.id("zoneId")?.to_owned();
        let name = self.read(format!("zones/{id}"), "zone")?.value()["name"].as_str().map(str::to_ascii_lowercase);
        Ok(Zone { id, name })
    }
}

// ── Texts ────────────────────────────────────────────────────────────

fn plain(value: &Value) -> String {
    match value {
        Value::Null => "nothing".into(),
        Value::String(text) if text.is_empty() => "nothing".into(),
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// `password`, `client_secret`, `api_token`; not `token_id` or `token_url`, which say what is meant.
fn secret(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    ["password", "secret", "token", "private_key", "api_key", "access_key", "authorization"].iter().any(|word| key.ends_with(word))
}

/// The value with what nobody should read on a screen taken out.
fn without_secrets(value: &Value) -> Value {
    match value {
        Value::Object(entries) => {
            let is_secret_text = entries.get("type") == Some(&json!("secret_text"));
            Value::Object(entries.iter().map(|(key, value)| {
                let hide = (secret(key) && value.is_string()) || (is_secret_text && key == "text");
                (key.clone(), if hide { json!("(not shown)") } else { without_secrets(value) })
            }).collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(without_secrets).collect()),
        other => other.clone(),
    }
}

/// A long text in lines RightPlace does not cut. A line that goes on says so, and a wide gap is
/// written out: otherwise the end of a comment could look like a line that counts.
fn lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let (mut letters, mut gap) = (Vec::new(), 0);
        for c in line.trim_end().chars().chain(['\0']) {
            if c.is_whitespace() {
                gap += 1;
                continue;
            }
            if gap > 12 { letters.extend(format!(" [{gap} spaces] ").chars()) } else { letters.extend(std::iter::repeat_n(' ', gap)) }
            gap = 0;
            if c != '\0' {
                letters.push(c);
            }
        }
        let parts = letters.chunks(LINE).count();
        out.extend(letters.chunks(LINE).enumerate().map(|(at, part)| {
            format!("{}{}{}", if at > 0 { "… (same line) " } else { "" }, part.iter().collect::<String>(), if at + 1 < parts { " …" } else { "" })
        }));
    }
    out
}

/// Characters that are not seen, or that turn the text around them: with them a line can read
/// differently from what is sent. They are written out.
fn visible(text: &str) -> String {
    let hidden = |c: char| matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}');
    text.chars().map(|c| if hidden(c) { format!("\\u{{{:x}}}", c as u32) } else { c.to_string() }).collect()
}

fn same(a: &Value, b: &Value) -> bool {
    let empty = |value: &Value| value.is_null() || value == "";
    a == b || (empty(a) && empty(b)) || matches!((a.as_f64(), b.as_f64()), (Some(a), Some(b)) if a == b)
}

/// Whether the entries that stay come in another order.
fn moved(before: &[Value], after: &[Value]) -> bool {
    let kept = |from: &[Value], other: &[Value]| from.iter().filter(|one| other.contains(one)).cloned().collect::<Vec<_>>();
    kept(before, after) != kept(after, before)
}

/// One changed value, whole: on one line when it is short, an entry a line for lists.
fn change(key: &str, old: &Value, new: &Value) -> Vec<String> {
    if let (Some(before), Some(after)) = (old.as_array(), new.as_array()) {
        let mut out: Vec<String> = Vec::new();
        for (word, from, other) in [("removed", before, after), ("added", after, before)] {
            out.extend(from.iter().filter(|one| !other.contains(one)).flat_map(|one| lines(&format!("{key}, {word}: {}", plain(&without_secrets(one))))));
        }
        if out.is_empty() || moved(before, after) {
            out.push(format!("{key}: in another order or number"));
        }
        return out;
    }
    if secret(key) {
        return vec![format!("{key}: replaced (not shown)")];
    }
    let (old, new) = (plain(&without_secrets(old)), plain(&without_secrets(new)));
    if old.chars().count() + new.chars().count() + key.len() < LINE - 10 && !old.contains('\n') && !new.contains('\n') {
        return vec![format!("{key}: {old} → {new}")];
    }
    [lines(&format!("{key}, now: {old}")), lines(&format!("{key}, new: {new}"))].concat()
}

/// A line or more for each given value that differs from what is there. Without knowing what is
/// there, for every given value.
fn changes(now: &Now, given: &Map<String, Value>) -> Vec<String> {
    given.iter().flat_map(|(key, new)| {
        let old = &now.value()[key.as_str()];
        match (now.unread(), new.as_array()) {
            (false, _) if same(old, new) => vec![],
            (false, _) => change(key, old, new),
            (true, _) if secret(key) => vec![format!("{key}: (not shown)")],
            (true, Some(entries)) if entries.is_empty() => vec![format!("{key}: empty")],
            (true, Some(entries)) => entries.iter().flat_map(|one| lines(&format!("{key}: {}", plain(&without_secrets(one))))).collect(),
            (true, None) => lines(&format!("{key}: {}", plain(&without_secrets(new)))),
        }
    }).collect()
}

/// For a call that replaces the whole thing: what is there and was not given may be lost.
fn left_out(now: &Now, given: &Map<String, Value>, cloudflares_own: &[&str]) -> Vec<String> {
    let gone: Vec<String> = now.value().as_object().into_iter().flatten()
        .filter(|(key, _)| !given.contains_key(*key) && !cloudflares_own.contains(&key.as_str()))
        .filter(|(_, value)| !value.is_null() && *value != &json!("") && *value != &json!([]) && *value != &json!({}))
        .map(|(key, value)| if value.is_boolean() { format!("{key} (now {})", if *value == json!(true) { "on" } else { "off" }) } else { key.clone() }).collect();
    if gone.is_empty() { vec![] } else { lines(&format!("Not given, so Cloudflare may set it back: {}", gone.join(", "))) }
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn pick(params: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter().filter(|key| !params[**key].is_null()).map(|key| ((*key).to_owned(), params[*key].clone())).collect()
}

/// A question about deleting a whole bucket or database: only where the person allowed that, and only
/// for a call that gives the name of what it deletes.
fn whole(call: &Call, kind: &str, name: String, given: &str, items: Vec<String>, warning: &str, now: &Now) -> Q {
    if !crate::deletion::allowed(call.ctx, call.resource_id) {
        return refuse(crate::deletion::OFF);
    }
    if !now.unread() && name != given {
        return refuse(format!("The {kind} is called {name}, not {given}. Nothing was deleted."));
    }
    Ok(deletion(kind, name, items, warning, now))
}

/// A question about deleting one thing. A lasting yes, which only another Applet can get here,
/// is for this kind of thing.
fn deletion(kind: &str, name: String, items: Vec<String>, warning: &str, now: &Now) -> Ask {
    Ask { action: format!("delete {kind}"), label: format!("Delete any {kind}"), title: format!("Delete {kind} {name}"), items, warning: Some(warning.into()), seen: now.value().clone(), hour: None }
}

// ── DNS ──────────────────────────────────────────────────────────────

const RECORD: &[&str] = &["type", "name", "content", "ttl", "proxied", "priority", "comment", "data"];

/// What is sent: with `data` (SRV, CAA) the method leaves the content and the priority out.
fn record_given(params: &Value) -> Map<String, Value> {
    let mut given = pick(params, RECORD);
    if params["data"].is_object() {
        given.remove("content");
        given.remove("priority");
    } else {
        given.remove("data");
    }
    given
}

fn record_text(record: &Value) -> String {
    let priority = record["priority"].as_i64().map(|p| format!(" (priority {p})")).unwrap_or_default();
    format!("{} {} → {}{priority}{}", plain(&record["type"]), plain(&record["name"]), plain(if record["content"].is_null() { &record["data"] } else { &record["content"] }), if record["proxied"] == true { ", proxied" } else { "" })
}

fn dns(zone: &Zone, title: String, items: Vec<String>, warning: Option<String>, seen: Value) -> Ask {
    Ask {
        action: format!("dns records {}", zone.id),
        label: format!("Add and change every DNS record of {}", zone.shown()),
        title, items, warning, seen,
        hour: Some("For one hour it may then add and change every DNS record of this domain without asking. Deleting a record and handing a name to other name servers still ask."),
    }
}

const DELEGATED: &str = "This name and everything below it is then answered by those name servers. The records of this domain at and below it stop working.";

/// Name servers for a part of the domain take over everything in it. No hour for DNS changes covers that.
fn name_servers(ask: Ask, zone: &Zone, effect: &str) -> Ask {
    Ask {
        action: format!("dns name servers {}", zone.id),
        label: format!("Hand every name of {} to other name servers", zone.shown()),
        warning: Some([ask.warning.as_deref().unwrap_or_default(), effect].join(" ").trim().to_owned()),
        hour: None,
        ..ask
    }
}

fn is_ns(kind: &Value) -> bool {
    kind.as_str().is_some_and(|kind| kind.trim().eq_ignore_ascii_case("NS"))
}

/// Names in other scripts have two spellings, and only one of them finds a record.
fn one_spelling(name: &str) -> bool {
    name.is_ascii() && !name.to_ascii_lowercase().contains("xn--")
}

/// `www` and `@` as Cloudflare keeps them: with the domain.
fn full_name(name: &str, zone: &str) -> String {
    let name = name.trim().trim_end_matches('.').to_ascii_lowercase();
    if name == "@" { zone.to_owned() } else if name == zone || name.ends_with(&format!(".{zone}")) { name } else { format!("{name}.{zone}") }
}

/// Whether a wildcard record answers this name: `*.example.com` also covers `a.b.example.com`.
fn covers(record: &Value, name: &str) -> bool {
    record["name"].as_str().and_then(|wildcard| wildcard.strip_prefix('*')).is_some_and(|parent| name.ends_with(&parent.to_ascii_lowercase()))
}

/// A new record takes nothing away only when nothing answers its name yet.
fn create_record(call: &Call) -> Q {
    let zone = call.zone()?;
    let given = call.text("name")?;
    let new = |name: &str| {
        let mut record = Value::Object(record_given(call.params));
        record["name"] = json!(name);
        lines(&format!("New: {}", record_text(&record)))
    };
    let delegates = is_ns(&call.params["type"]);
    let finish = |ask: Ask| if delegates { name_servers(ask, &zone, DELEGATED) } else { ask };
    let unsure = || Some(format!("{LIVE} What this name has now could not be read."));
    let Some(domain) = zone.name.as_deref().filter(|domain| one_spelling(domain) && one_spelling(given)) else {
        return Ok(finish(dns(&zone, format!("Add a DNS record {given}"), new(given), unsure(), Value::Null)));
    };
    let name = full_name(given, domain);
    let records = |filter: &str, value: &str| -> cf::T<Vec<Value>> {
        let query = vec![(filter.to_owned(), value.to_owned()), ("per_page".into(), "1000".into())];
        let found = call.fetch(Req { query, ..Req::get(format!("zones/{}/dns_records", zone.id)) })?;
        found.as_array().cloned().filter(|found| found.len() < 1000).ok_or_else(|| cf::Thrown::error("too many"))
    };
    let title = format!("Add a DNS record to {name}");
    let there = |found: &[Value]| found.iter().flat_map(|record| lines(&format!("There now: {}", record_text(record)))).collect::<Vec<_>>();
    let exact = records("name.exact", &name);
    let others = if delegates { records("name.endswith", &format!(".{name}")) } else if name.starts_with('*') { Ok(vec![]) } else { records("name.startswith", "*.").map(|all| all.into_iter().filter(|record| covers(record, &name)).collect()) };
    let (Ok(exact), Ok(others)) = (exact, others) else { return Ok(finish(dns(&zone, title, new(&name), unsure(), Value::Null))) };
    let found = [exact.clone(), others.clone()].concat();
    let everything = name.starts_with('*');
    if found.is_empty() && !delegates && !everything {
        return Err(No::Run);
    }
    // Beside records of another kind it takes nothing away: a TXT next to an address.
    let kind = call.params["type"].as_str().unwrap_or_default().trim().to_ascii_uppercase();
    let address = |kind: &str| matches!(kind, "A" | "AAAA" | "CNAME");
    let joins = exact.iter().any(|record| record["type"].as_str().is_some_and(|there| (there == kind && kind != "TXT") || (address(there) && address(&kind)) || there == "CNAME" || there == "NS"));
    // Another record beside it is no other state: several new ones may wait for the person together.
    let competes = |record: &&Value| {
        let there = record["type"].as_str().unwrap_or_default();
        delegates || everything || matches!(there, "CNAME" | "NS") || (address(there) && address(&kind)) || others.contains(record)
    };
    let seen: Vec<&Value> = found.iter().filter(competes).collect();
    let warning = if everything {
        Some("Every name of this domain without a record of its own then gets this answer.".to_owned())
    } else if delegates {
        None
    } else {
        (joins || !others.is_empty()).then(|| format!("This name already answers. {LIVE}"))
    };
    Ok(finish(dns(&zone, title, [new(&name), there(&found)].concat(), warning, json!(seen))))
}

fn record_name(now: &Now, otherwise: String) -> String {
    if now.unread() { otherwise } else { format!("{} {}", plain(&now.value()["type"]), plain(&now.value()["name"])) }
}

fn update_record(call: &Call) -> Q {
    let zone = call.zone()?;
    let id = call.id("recordId")?;
    let now = call.read(format!("zones/{}/dns_records/{id}", zone.id), "DNS record")?;
    let mut given = record_given(call.params);
    if let (Some(name), Some(domain)) = (call.params["name"].as_str(), zone.name.as_deref().filter(|domain| one_spelling(domain))) {
        given.insert("name".into(), json!(full_name(name, domain)));
    }
    let items = changes(&now, &given);
    something(&items, &now)?;
    // How long an answer is kept, or a note, redirects nothing.
    let small = !now.unread() && given.iter().all(|(key, new)| matches!(key.as_str(), "ttl" | "comment") || same(&now.value()[key.as_str()], new));
    let ask = dns(&zone, format!("Change DNS record {}", record_name(&now, format!("{id} of {}", zone.shown()))), items, (!small).then(|| LIVE.to_owned()), now.value().clone());
    let (was, becomes) = (is_ns(&now.value()["type"]), is_ns(&call.params["type"]));
    Ok(match (now.unread(), was, becomes) {
        _ if small => ask,
        (true, _, _) => name_servers(ask, &zone, "What this record is now could not be read."),
        (_, _, true) => name_servers(ask, &zone, DELEGATED),
        (_, true, false) => name_servers(ask, &zone, "This name and everything below it is then no longer answered by the name servers it was given to."),
        _ => ask,
    })
}

/// Core shows a hundred lines. What does not fit would be approved unseen.
const MOST_LINES: usize = 90;

/// Many changes in one question, the ones that take something away first.
fn change_records(call: &Call) -> Q {
    let zone = call.zone()?;
    let list = |key: &str| call.params[key].as_array().cloned().unwrap_or_default();
    let (deletes, patches, posts) = (list("deletes"), list("patches"), list("posts"));
    if deletes.len() + patches.len() + posts.len() == 0 {
        return refuse("Nothing to change was given.");
    }
    let too_many = || refuse(format!("That is more than one question can show. Send fewer changes at once: at most {MOST_LINES} lines."));
    if deletes.len() + patches.len() + posts.len() > MOST_LINES {
        return too_many();
    }
    // One read of the zone; only what is not in it is asked for by itself.
    let query = vec![("per_page".to_owned(), "1000".to_owned())];
    let all = call.fetch(Req { query, ..Req::get(format!("zones/{}/dns_records", zone.id)) }).ok().and_then(|found| found.as_array().cloned()).unwrap_or_default();
    let now = |item: &Value| -> Q<Now> {
        let id = item["id"].as_str().unwrap_or_default();
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return refuse("Every change and deletion needs the id of a record.");
        }
        match all.iter().find(|record| record["id"] == id) {
            Some(record) => Ok(Now::Is(record.clone())),
            None => call.read(format!("zones/{}/dns_records/{id}", zone.id), "DNS record"),
        }
    };
    let id_of = |item: &Value| item["id"].as_str().unwrap_or_default().to_owned();
    let (mut items, mut seen, mut live, mut servers) = (Vec::new(), Vec::new(), !deletes.is_empty(), false);
    for item in &deletes {
        let there = now(item)?;
        servers |= is_ns(&there.value()["type"]);
        items.extend(lines(&format!("Delete: {}", if there.unread() { id_of(item) } else { record_text(there.value()) })));
        seen.push(there.value().clone());
    }
    for item in &patches {
        let there = now(item)?;
        let mut given = record_given(item);
        if let (Some(name), Some(domain)) = (item["name"].as_str(), zone.name.as_deref().filter(|domain| one_spelling(domain))) {
            given.insert("name".into(), json!(full_name(name, domain)));
        }
        servers |= is_ns(&there.value()["type"]) || is_ns(&item["type"]);
        live |= there.unread() || given.iter().any(|(key, new)| !matches!(key.as_str(), "ttl" | "comment") && !same(&there.value()[key.as_str()], new));
        let name = record_name(&there, id_of(item));
        items.extend(changes(&there, &given).into_iter().map(|line| format!("Change {name}: {line}")));
        seen.push(there.value().clone());
    }
    for item in &posts {
        servers |= is_ns(&item["type"]);
        let mut record = Value::Object(record_given(item));
        if let (Some(name), Some(domain)) = (item["name"].as_str(), zone.name.as_deref()) {
            record["name"] = json!(full_name(name, domain));
        }
        // A name that answers already gets another answer.
        live |= all.is_empty() || all.iter().any(|there| there["name"] == record["name"] || covers(there, record["name"].as_str().unwrap_or_default()));
        items.extend(lines(&format!("Add: {}", record_text(&record))));
    }
    if items.is_empty() {
        return Err(No::Run); // every value is there already
    }
    if items.len() > MOST_LINES {
        return too_many();
    }
    let title = format!("Make {} to the DNS of {}", count(deletes.len() + patches.len() + posts.len(), "change"), zone.shown());
    let mut ask = dns(&zone, title, items, live.then(|| LIVE.to_owned()), json!(seen));
    if servers {
        ask = name_servers(ask, &zone, DELEGATED);
    }
    if !deletes.is_empty() {
        // An hour for adding and changing covers no deletion.
        ask.action = format!("dns deletions {}", zone.id);
        ask.label = format!("Delete DNS records of {}", zone.shown());
        ask.hour = None;
    }
    Ok(ask)
}

fn delete_record(call: &Call) -> Q {
    let zone = call.zone()?;
    let id = call.id("recordId")?;
    let now = call.read(format!("zones/{}/dns_records/{id}", zone.id), "DNS record")?;
    let items = if now.unread() { vec![] } else { lines(&record_text(now.value())) };
    Ok(deletion("DNS record", record_name(&now, format!("{id} of {}", zone.shown())), items, LIVE, &now))
}

fn zone_setting(call: &Call) -> Q {
    let zone = call.zone()?;
    let setting = call.id("settingId")?;
    let now = call.read(format!("zones/{}/settings/{setting}", zone.id), "zone setting")?;
    let items = changes(&now, &Map::from_iter([("value".to_owned(), call.params["value"].clone())]));
    something(&items, &now)?;
    Ok(Ask { action: format!("zone settings {}", zone.id), label: format!("Change every setting of {}", zone.shown()), title: format!("Change {setting} of {}", zone.shown()), items, warning: Some("This changes how the live site is served.".into()), seen: now.value()["value"].clone(), hour: None })
}

/// The one rule `ruleId` names, as it is now; `Unread` when nobody can tell.
fn rule_now(call: &Call, zone: &Zone, kind: &str) -> Q<Now> {
    let phase = match kind {
        "redirect" => "http_request_dynamic_redirect",
        "firewall" => "http_request_firewall_custom",
        _ => return refuse("kind is redirect or firewall"),
    };
    let id = call.id("ruleId")?;
    match call.read(format!("zones/{}/rulesets/phases/{phase}/entrypoint", zone.id), "rule")? {
        Now::Unread => Ok(Now::Unread),
        Now::Is(set) => set["rules"].as_array().into_iter().flatten().find(|rule| rule["id"] == id).cloned().map_or_else(|| refuse("There is no such rule. Nothing was changed."), |rule| Ok(Now::Is(rule))),
    }
}

fn rule_lines(rule: &Value) -> Vec<String> {
    let to = &rule["action_parameters"]["from_value"]["target_url"];
    let to = if to["value"].is_string() { &to["value"] } else { &to["expression"] };
    let does = if to.is_string() { format!("Go to: {}", plain(to)) } else { format!("Does: {}", plain(&rule["action"])) };
    [lines(&format!("When: {}", plain(&rule["expression"]))), lines(&does)].concat()
}

/// Redirects and firewall rules decide who reaches the site at all.
fn rule(verb: &str, call: &Call) -> Q {
    let zone = call.zone()?;
    let kind = match verb { "saveRedirect" => "redirect", "saveFirewallRule" => "firewall", _ => call.text("kind")? };
    let what = if kind == "firewall" { "firewall rule" } else { "redirect" };
    let now = if call.params["ruleId"].is_string() { Some(rule_now(call, &zone, kind)?) } else { None };
    let seen = now.as_ref().map_or(Value::Null, |now| now.value().clone());
    let was = |now: &Now| now.name("description", "");
    if verb == "deleteRule" {
        let now = now.map_or_else(|| refuse("ruleId is required"), Ok)?;
        return Ok(deletion(what, format!("{} of {}", was(&now), zone.shown()), rule_lines(now.value()), LIVE, &now));
    }
    let mut items: Vec<String> = Vec::new();
    if let Some(now) = &now {
        items.push(format!("Now: {}", was(now)));
        items.extend(rule_lines(now.value()));
        items.push("Then:".into());
    }
    if verb == "saveRedirect" {
        let begins = call.params["pathBegins"] == true;
        let path = call.params["path"].as_str().unwrap_or_default();
        items.extend(lines(&format!("From: {}{path}{}", call.text("host")?, if path.is_empty() || path == "/" { ", every page" } else if begins { " and what is below it" } else { "" })));
        items.extend(lines(&format!("To: {}{}", call.text("to")?, if call.params["keepPath"] == true { ", with the same path" } else { "" })));
        let status = call.params["status"].as_u64().unwrap_or(301);
        items.push(format!("Answer: {status}{}", if matches!(status, 301 | 308) { ", which browsers keep: it is hard to take back" } else { "" }));
    } else {
        items.extend(lines(&format!("When: {}", call.text("expression")?)));
        items.extend(lines(&format!("Does: {}", call.text("action")?)));
    }
    if call.params["enabled"] == false {
        items.push("Switched off for now.".into());
    }
    let warning = if verb == "saveRedirect" { "Visitors of these pages are sent elsewhere at once." } else { "A rule that fits too much locks visitors out, also you." };
    Ok(Ask { action: format!("{verb} {}", zone.id), label: format!("Change every {what} of {}", zone.shown()), title: format!("{} a {what} of {}", if now.is_some() { "Change" } else { "Add" }, zone.shown()), items, warning: Some(warning.into()), seen, hour: None })
}

fn mail(verb: &str, call: &Call) -> Q {
    if verb == "addMailAddress" {
        let email = call.text("email")?;
        return Ok(Ask { action: "mail address".into(), label: "Add addresses mail may be forwarded to".into(), title: format!("Ask {email} to accept forwarded mail"), items: vec!["Cloudflare sends a mail there. Forwarding works once somebody there says yes.".into()], warning: None, seen: Value::Null, hour: None });
    }
    let zone = call.zone()?;
    let base = format!("zones/{}/email/routing", zone.id);
    if verb == "enableMailForwarding" {
        let records = call.read(format!("zones/{}/dns_records?type=MX&per_page=100", zone.id), "domain")?;
        let mx: Vec<String> = records.value().as_array().into_iter().flatten().filter(|one| one["type"] == "MX").map(record_text).collect();
        let mut items = vec!["Cloudflare adds its own MX and SPF records and locks them.".to_owned()];
        if records.unread() {
            items.push("Where the mail goes now could not be read.".into());
        } else if mx.is_empty() {
            items.push("No mail server is set for this domain now.".into());
        } else {
            items.push("Mail goes to these servers now:".into());
            items.extend(mx.iter().flat_map(|one| lines(one)));
        }
        let warning = if records.unread() || !mx.is_empty() { "The mailboxes of this domain can stop getting mail." } else { "Mail to this domain then goes through Cloudflare." };
        return Ok(Ask { action: format!("mail on {}", zone.id), label: format!("Turn on mail forwarding for {}", zone.shown()), title: format!("Turn on mail forwarding for {}", zone.shown()), items, warning: Some(warning.into()), seen: json!(mx), hour: None });
    }
    let words = |rule: &Value| format!("{} → {}", rule["matchers"][0]["value"].as_str().unwrap_or("every other address"), rule["actions"][0]["value"][0].as_str().unwrap_or("nobody: it is dropped"));
    if verb == "deleteMailForward" {
        let now = call.read(format!("{base}/rules/{}", call.id("ruleId")?), "mail forward")?;
        return Ok(deletion("mail forward", format!("of {}", zone.shown()), if now.unread() { vec![] } else { vec![words(now.value())] }, "Mail to this address is then no longer delivered there.", &now));
    }
    let (address, to) = (call.text("address")?, call.text("to")?);
    let now = if address == "*" { call.read(format!("{base}/rules/catch_all"), "mail forward")? } else {
        match call.read(format!("{base}/rules?per_page=50"), "domain")? {
            Now::Unread => Now::Unread,
            Now::Is(all) => Now::Is(all.as_array().into_iter().flatten().find(|rule| rule["matchers"][0]["value"].as_str().is_some_and(|one| one.eq_ignore_ascii_case(address))).cloned().unwrap_or(Value::Null)),
        }
    };
    let shown = if address == "*" { format!("every other address of {}", zone.shown()) } else { address.to_owned() };
    let mut items = Vec::new();
    if now.unread() {
        items.push("Where it goes now could not be read.".into());
    } else if !now.value().is_null() {
        items.push(format!("Now: {}", words(now.value())));
    }
    items.push(format!("Then: {shown} → {to}"));
    Ok(Ask { action: format!("mail {}", zone.id), label: format!("Decide where the mail of {} goes", zone.shown()), title: format!("Forward mail for {shown}"), items, warning: Some(format!("{to} then gets this mail, also what others must not read.")), seen: now.value().clone(), hour: None })
}

fn purge(call: &Call) -> Q {
    let zone = call.zone()?;
    let files: Vec<String> = call.params["files"].as_array().into_iter().flatten().map(plain).collect();
    let (title, items) = if files.is_empty() {
        (format!("Purge the entire cache of {}", zone.shown()), vec!["Every file is fetched from your server again, which can slow it down for a while.".into()])
    } else {
        (format!("Purge {} from the cache of {}", count(files.len(), "file"), zone.shown()), files.iter().flat_map(|file| lines(file)).collect())
    };
    Ok(Ask { action: format!("purge {}", zone.id), label: format!("Purge the cache of {}", zone.shown()), title, items, warning: None, seen: Value::Null, hour: Some("For one hour it may then purge the cache of this domain as often as it likes.") })
}

fn count(n: usize, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}

// ── Zero Trust Access ────────────────────────────────────────────────

const ACCESS_OWN: &[&str] = &["id", "uid", "aud", "created_at", "updated_at"];

fn access_app(call: &Call) -> Q<Now> {
    call.read_in_account(&format!("access/apps/{}", call.id("appId")?), "Access application")
}

fn access_policy(call: &Call) -> Q<Now> {
    let policy = call.read_in_account(&format!("access/apps/{}/policies/{}", call.id("appId")?, call.id("policyId")?), "Access policy")?;
    if policy.value()["reusable"] == true {
        return refuse("This policy is shared by several applications. Cloudflare does not change or delete it here.");
    }
    Ok(policy)
}

fn access(title: String, items: Vec<String>, warning: Option<&str>, seen: Value) -> Ask {
    Ask { action: "access".into(), label: "Change who may reach every site behind Access".into(), title, items, warning: warning.map(str::to_owned), seen, hour: None }
}

fn only_the_name(items: &[String]) -> bool {
    matches!(items, [one] if one.starts_with("name: "))
}

fn security(verb: &str, call: &Call) -> Q {
    let app_name = |now: &Now, id: &str| match now.value()["domain"].as_str() {
        Some(domain) => format!("{} ({domain})", now.name("name", id)),
        None => now.name("name", id),
    };
    match verb {
        "createAccessApp" => {
            let app = object(&call.params["app"]);
            let warning = match app.get("policies").and_then(Value::as_array) {
                Some(policies) if !policies.is_empty() => "Only those its policies allow can then reach this address. A bypass policy opens it to everybody.",
                _ => "Nobody can reach this address any more until a policy allows them.",
            };
            Ok(access(format!("Add an Access application for {}", plain(&call.params["app"]["domain"])), changes(&Now::Unread, &app), Some(warning), Value::Null))
        }
        "updateAccessApp" => {
            let now = access_app(call)?;
            let app = object(&call.params["app"]);
            let items: Vec<String> = changes(&now, &app).into_iter().chain(left_out(&now, &app, ACCESS_OWN)).collect();
            something(&items, &now)?;
            Ok(access(format!("Change Access application {}", app_name(&now, call.id("appId")?)), items.clone(), (!only_the_name(&items)).then_some("This changes who may reach it."), now.value().clone()))
        }
        "deleteAccessApp" => {
            let now = access_app(call)?;
            let effect = match now.value()["type"].as_str() {
                Some("self_hosted") => "This removes its protection: anybody who knows the address can then reach it.",
                Some("saas") => "People can then no longer sign in to it through Cloudflare.",
                _ => "What it protects or signs in to changes at once.",
            };
            Ok(deletion("Access application", app_name(&now, call.id("appId")?), vec![], effect, &now))
        }
        "createAccessPolicy" => {
            let app = access_app(call)?;
            let policy = object(&call.params["policy"]);
            Ok(access(format!("Add policy {} to {}", plain(&call.params["policy"]["name"]), app_name(&app, call.id("appId")?)), changes(&Now::Unread, &policy), Some("This changes who may reach it."), app.value()["updated_at"].clone()))
        }
        "updateAccessPolicy" => {
            let now = access_policy(call)?;
            let items = changes(&now, &object(&call.params["policy"]));
            something(&items, &now)?;
            Ok(access(format!("Change Access policy {}", now.name("name", call.id("policyId")?)), items.clone(), (!only_the_name(&items)).then_some("This changes who may reach the application."), now.value().clone()))
        }
        _ => {
            let now = access_policy(call)?;
            let decision = now.value()["decision"].as_str().map(|decision| format!("Decision: {decision}"));
            Ok(deletion("Access policy", now.name("name", call.id("policyId")?), decision.into_iter().collect(), "This changes who may reach the application.", &now))
        }
    }
}

// ── Storage ──────────────────────────────────────────────────────────

fn storage(verb: &str, call: &Call) -> Q {
    match verb {
        "deleteBucket" => {
            let name = call.text("name")?;
            let now = call.read_in_account(&format!("r2/buckets/{}", js::encode_uri_component(name)), "R2 bucket")?;
            whole(call, "R2 bucket", name.to_owned(), name, vec![], FOR_GOOD, &now)
        }
        "deleteObjects" => {
            let bucket = call.text("bucket")?;
            let keys: Vec<String> = call.params["keys"].as_array().into_iter().flatten().map(plain).collect();
            Ok(Ask { action: format!("delete files {bucket}"), label: format!("Delete files from R2 bucket {bucket}"), title: format!("Delete {} from R2 bucket {bucket}", count(keys.len(), "file")), ..deletion("file", String::new(), keys.iter().flat_map(|key| lines(key)).collect(), FOR_GOOD, &Now::Unread) })
        }
        "uploadR2File" => {
            let (bucket, key) = (call.text("bucket")?, call.text("key")?);
            let bytes = call.params["text"].as_str().map_or_else(|| call.params["base64"].as_str().map_or(0, |data| data.trim().trim_end_matches('=').len() * 3 / 4), str::len);
            // `None`: nobody can tell.
            let there = crate::uploads::is_there(call.ctx, call.resource_id, bucket, key).ok();
            if there == Some(true) && call.params["replace"] != true {
                return refuse(format!("{key} is in the bucket already. Send replace: true to put this in its place, or take another key. Nothing was changed."));
            }
            let mut items = vec![format!("Size: {bytes} bytes")];
            if let Some(text) = call.params["text"].as_str() {
                items.push("Begins with:".into());
                items.extend(lines(&text.chars().take(600).collect::<String>()));
            }
            let warning = (there != Some(false)).then(|| "A file already at this place is replaced. Its old content is lost.".to_owned());
            Ok(Ask { action: format!("upload files {bucket}"), label: format!("Upload files to R2 bucket {bucket}"), title: format!("Upload {key} to R2 bucket {bucket}"), items, warning, seen: json!(there), hour: Some("For one hour it may then upload and replace files in this bucket without asking.") })
        }
        "uploadPrepared" => {
            let (bucket, key) = (call.text("bucket")?, call.text("key")?);
            let title = format!("Upload {key} to R2 bucket {bucket}");
            let ask = Ask { action: format!("upload files {bucket}"), label: format!("Upload files to R2 bucket {bucket}"), title, items: vec![], warning: Some("A file already at this place is replaced. Its old content is lost.".into()), seen: Value::Null, hour: None };
            Ok(ask)
        }
        "deleteD1Database" => {
            let id = call.id("databaseId")?;
            let now = call.read_in_account(&format!("d1/database/{id}"), "D1 database")?;
            let items = now.value()["file_size"].as_i64().map(|bytes| format!("Size: {} KB", bytes / 1024)).into_iter().collect();
            // Its size changes with every write; the yes is for this database.
            let seen = Now::Is(now.value()["name"].clone());
            whole(call, "D1 database", now.name("name", id), call.text("name")?, items, "All its tables and rows are lost. This cannot be undone.", &seen)
        }
        "queryD1" => {
            let sql = call.text("sql")?;
            if crate::sql::only_reads(sql) {
                return Err(No::Run);
            }
            let id = call.id("databaseId")?;
            let now = call.read_in_account(&format!("d1/database/{id}"), "D1 database")?;
            let mut items = lines(sql);
            if let Some(values) = call.params["params"].as_array().filter(|values| !values.is_empty()) {
                items.extend(lines(&format!("Values: {}", Value::Array(values.clone()))));
            }
            Ok(Ask {
                action: format!("sql {id}"),
                label: format!("Run any SQL on D1 database {}, also SQL that deletes", now.name("name", id)),
                title: format!("Run SQL on D1 database {}", now.name("name", id)),
                items,
                warning: Some("This can change or delete the data in this database. It cannot be undone here.".into()),
                seen: now.value()["name"].clone(),
                // Nobody can say what the next statement would do.
                hour: None,
            })
        }
        "deleteKvNamespace" => {
            let id = call.id("namespaceId")?;
            let now = call.read_in_account(&format!("storage/kv/namespaces/{id}"), "KV namespace")?;
            whole(call, "KV namespace", now.name("title", id), call.text("name")?, vec![], "All its keys are lost. This cannot be undone.", &now)
        }
        "putKvValue" | "deleteKvKey" => kv_key(verb, call),
        "updateHyperdriveConfig" => {
            let id = call.id("configId")?;
            let now = call.read_in_account(&format!("hyperdrive/configs/{id}"), "Hyperdrive config")?;
            let origin = if now.unread() { Now::Unread } else { Now::Is(now.value()["origin"].clone()) };
            let (config, server) = (pick(call.params, &["name", "caching"]), object(&call.params["origin"]));
            // The limits and certificates of a config stay when they are not given.
            let items = [changes(&now, &config), changes(&origin, &server), left_out(&now, &config, &["origin", "id", "created_on", "modified_on", "mtls", "origin_connection_limit"]), left_out(&origin, &server, &[])].concat();
            something(&items, &now)?;
            let redirects = now.unread() || !changes(&origin, &server).is_empty() || !left_out(&origin, &server, &[]).is_empty();
            Ok(Ask { action: "hyperdrive".into(), label: "Change every Hyperdrive config".into(), title: format!("Change Hyperdrive config {}", now.name("name", id)), items, warning: redirects.then(|| "Workers that use it reach their database through these settings.".into()), seen: now.value().clone(), hour: None })
        }
        _ => {
            let id = call.id("configId")?;
            let now = call.read_in_account(&format!("hyperdrive/configs/{id}"), "Hyperdrive config")?;
            let host = now.value()["origin"]["host"].as_str().map(|host| format!("Database host: {host}"));
            whole(call, "Hyperdrive config", now.name("name", id), call.text("name")?, host.into_iter().collect(), "Workers that use it lose their database.", &now)
        }
    }
}

fn kv_key(verb: &str, call: &Call) -> Q {
    let (id, key) = (call.id("namespaceId")?, call.text("key")?);
    let namespace = call.read_in_account(&format!("storage/kv/namespaces/{id}"), "KV namespace")?.name("title", id);
    // Whether the key is there; `None` when that could not be read. (Its list is up to a minute late.)
    let now = match call.fetch(Req::get(format!("accounts/{}/storage/kv/namespaces/{id}/metadata/{}", call.account()?, js::encode_uri_component(key)))) {
        Ok(_) => Some(true),
        // Not every 404: one can also mean that Cloudflare did not understand the address.
        Err(error) if error.cf_status == Some(404.0) && error.message.to_ascii_lowercase().contains("key not found") => Some(false),
        Err(_) => None,
    };
    let ask = |label: &str, title, items, warning: String, hour: Option<&'static str>| Ask { action: format!("{verb} {id}"), label: format!("{label} of KV namespace {namespace}"), title, items, warning: Some(warning), seen: json!(now), hour };
    if verb == "deleteKvKey" {
        return Ok(ask("Delete every key", format!("Delete key {key} from KV namespace {namespace}"), vec![], FOR_GOOD.into(), None));
    }
    if now == Some(false) {
        return Err(No::Run); // a new key replaces nothing
    }
    let value = call.params["value"].as_str().unwrap_or_default();
    let items = if value.is_empty() { vec!["New value: empty".into()] } else { [vec![format!("New value, {}:", count(value.chars().count(), "character"))], lines(value)].concat() };
    let warning = if now.is_none() { "Whether the key has a value now could not be read. If it has, that value is lost." } else { "The value it has now is lost. Its expiry and its metadata stay." };
    Ok(ask("Replace every value", format!("Replace the value of {key} in KV namespace {namespace}"), items, warning.into(), Some("For one hour it may then replace every value of this namespace without asking.")))
}

// ── Tunnels ──────────────────────────────────────────────────────────

fn rule_text(rule: &Value) -> String {
    let rest: Map<String, Value> = object(rule).into_iter().filter(|(key, value)| !matches!(key.as_str(), "hostname" | "service" | "path") && value != &json!({})).collect();
    let options = if rest.is_empty() { String::new() } else { format!(" with {}", Value::Object(rest)) };
    let path = rule["path"].as_str().filter(|path| !path.is_empty()).map(|path| format!(" (path {path})")).unwrap_or_default();
    format!("{}{path} → {}{options}", rule["hostname"].as_str().filter(|host| !host.is_empty()).unwrap_or("everything else"), plain(&rule["service"]))
}

fn tunnel(verb: &str, call: &Call) -> Q {
    let id = call.id("tunnelId")?;
    let tunnel = call.read_in_account(&format!("cfd_tunnel/{id}"), "tunnel")?;
    let name = tunnel.name("name", id);
    if verb == "deleteTunnel" {
        if matches!(tunnel.value()["status"].as_str(), Some("healthy" | "degraded")) {
            return refuse(format!("Tunnel {name} is in use. Cloudflare deletes a tunnel only when no connector is connected. Nothing was changed."));
        }
        // Its other fields change by themselves; the yes is for this tunnel.
        return Ok(deletion("tunnel", name.clone(), vec![], "Its connectors can then no longer connect. This cannot be undone.", &Now::Is(json!(name))));
    }
    let read = call.read_in_account(&format!("cfd_tunnel/{id}/configurations"), "tunnel configuration")?;
    let now = if read.unread() { Now::Unread } else { Now::Is(read.value()["config"].clone()) };
    let new = object(&call.params["config"]);
    // Compared as values: two different rules can read alike.
    let rules = |config: &Value| config["ingress"].as_array().cloned().unwrap_or_default();
    let (before, after) = (rules(now.value()), rules(&call.params["config"]));
    let mut items: Vec<String> = before.iter().filter(|rule| !after.contains(rule)).flat_map(|rule| lines(&format!("Removed: {}", rule_text(rule)))).collect();
    items.extend(after.iter().filter(|rule| !before.contains(rule)).flat_map(|rule| lines(&format!("{}: {}", if now.unread() { "Rule" } else { "Added" }, rule_text(rule)))));
    // The first rule that fits is used, so a new or moved one can take another's names.
    let last_kept = after.iter().rposition(|rule| before.contains(rule) && ["hostname", "path"].iter().any(|part| rule[*part].as_str().is_some_and(|text| !text.is_empty())));
    let ahead = last_kept.is_some_and(|last| after[..last].iter().any(|rule| !before.contains(rule)));
    if before != after && !now.unread() && (items.is_empty() || ahead || moved(&before, &after)) {
        items.push("The first rule that fits is used. All rules in their new order:".into());
        items.extend(after.iter().enumerate().flat_map(|(at, rule)| lines(&format!("{}. {}", at + 1, rule_text(rule)))));
    }
    let others: Map<String, Value> = new.clone().into_iter().filter(|(key, _)| key != "ingress").collect();
    items.extend(changes(&now, &others));
    // Cloudflare sets `warp-routing` itself, from the routes of the tunnel.
    items.extend(left_out(&now, &new, &["warp-routing"]));
    if now.unread() && after.is_empty() {
        items.push("No rules: the tunnel then serves nothing".into());
    }
    something(&items, &now)?;
    Ok(Ask { action: format!("tunnel {id}"), label: format!("Change all rules of tunnel {name}"), title: format!("Change the rules of tunnel {name}"), items, warning: Some("What the tunnel serves can go offline.".into()), seen: now.value().clone(), hour: None })
}

/// Whether a rule without a path takes every request for `host`, as `takes` in the tunnels module.
fn rule_takes(rule: &Value, host: &str) -> bool {
    let of = rule["hostname"].as_str().unwrap_or_default().trim().to_ascii_lowercase();
    plain(&rule["path"]) == "nothing" && (of.is_empty() || of == "*" || of == host || of.strip_prefix('*').is_some_and(|below| host.ends_with(below)))
}

/// An address of a tunnel: its rule and its DNS record. The tunnels module (`address.rs`) does the same reads.
fn tunnel_address(call: &Call) -> Q {
    let id = call.id("tunnelId")?;
    let host = call.text("hostname")?.trim().trim_end_matches('.').to_ascii_lowercase();
    let service = call.text("service")?.trim();
    let tunnel = call.read_in_account(&format!("cfd_tunnel/{id}"), "tunnel")?;
    let name = tunnel.name("name", id);
    let read = call.read_in_account(&format!("cfd_tunnel/{id}/configurations"), "tunnel configuration")?;
    let rules = read.value()["config"]["ingress"].as_array().cloned().unwrap_or_default();
    let own = rules.iter().position(|rule| rule["hostname"].as_str().is_some_and(|one| one.eq_ignore_ascii_case(&host)) && plain(&rule["path"]) == "nothing");
    // The first rule that fits is used. One that stands behind another does nothing, and the call moves it ahead.
    let first = rules.iter().position(|rule| rule_takes(rule, &host));
    let same_rule = own.is_some() && own == first && own.is_some_and(|at| rules[at]["service"] == service);
    let other_service = own.is_some_and(|at| rules[at]["service"] != service);
    let mut items = vec![];
    if let Some(at) = own.filter(|at| rules[*at]["service"] != service) {
        items.extend(lines(&format!("Rule, now: {}", rule_text(&rules[at]))));
    }
    if !same_rule {
        items.extend(lines(&format!("Rule, new: {host} → {service}")));
    }
    // The last rule that only answers with an error loses nothing.
    let ahead_of = first.filter(|at| own != Some(*at)).map(|at| &rules[at]).filter(|rule| !rule["service"].as_str().is_some_and(|service| service.starts_with("http_status:")));
    if let Some(rule) = ahead_of {
        items.extend(lines(&format!("It takes this name from the rule: {}", rule_text(rule))));
    }
    if read.unread() {
        items.push("The rules of this tunnel could not be read.".into());
    }

    let target = format!("{id}.cfargotunnel.com");
    let zone = call.fetch(Req::get("zones?per_page=50&page=1")).ok()
        .and_then(|zones| zones.as_array().cloned().filter(|zones| zones.len() < 50))
        .and_then(|zones| zones.into_iter().filter(|zone| zone["name"].as_str().is_some_and(|name| host == name || host.ends_with(&format!(".{name}")))).max_by_key(|zone| zone["name"].as_str().map_or(0, str::len)));
    let records = |filter: &str| zone.as_ref()
        .and_then(|zone| call.fetch(Req::get(format!("zones/{}/dns_records?{filter}&per_page=1000", plain(&zone["id"])))).ok())
        .and_then(|found| found.as_array().cloned().filter(|found| found.len() < 1000));
    let there = records(&format!("name.exact={host}"));
    let everything = host.starts_with('*');
    // A name without any record of its own is answered by a wildcard record, which then no longer answers it.
    let wild: Option<Vec<Value>> = match &there {
        Some(found) if found.is_empty() && !everything => records("name.startswith=*.").map(|all| all.into_iter().filter(|record| covers(record, &host)).collect()),
        Some(_) => Some(vec![]),
        None => None,
    };
    let address = |record: &&Value| matches!(record["type"].as_str(), Some("A" | "AAAA" | "CNAME"));
    let (own, others): (Vec<&Value>, Vec<&Value>) = there.iter().flatten().filter(address).partition(|record| record["type"] == "CNAME" && record["content"].as_str().is_some_and(|content| content.eq_ignore_ascii_case(&target)));
    if !others.is_empty() && call.params["replaceDns"] != true {
        let found: Vec<String> = others.iter().map(|record| record_text(record)).collect();
        return refuse(format!("{host} already leads somewhere else: {}. Nothing was changed. If the person wants the tunnel in its place, call again with replaceDns: true.", found.join("; ")));
    }
    items.extend(others.iter().flat_map(|record| lines(&format!("DNS record, removed: {}", record_text(record)))));
    items.extend(wild.iter().flatten().flat_map(|record| lines(&format!("This name is answered now by: {}", record_text(record)))));
    let same_record = own.iter().any(|record| record["proxied"] == true);
    if !same_record {
        items.extend(lines(&format!("DNS record, new: CNAME {host} → {target}, proxied")));
    }
    if wild.is_none() {
        items.push("What this name has now could not be read. A record that leads somewhere else is replaced only when replaceDns is given.".into());
        if call.params["replaceDns"] == true {
            items.push("replaceDns is given: such a record is then deleted.".into());
        }
    } else if same_rule && same_record && others.is_empty() {
        return Err(No::Run);
    }
    let open = "Everybody who knows this address can then reach the app, unless an Access application protects it.";
    let loses = other_service || !others.is_empty() || ahead_of.is_some() || wild.as_ref().is_some_and(|wild| !wild.is_empty());
    let warning = [
        loses.then_some("What answers at this name now is then no longer reached."),
        everything.then_some("Every name of this domain without a record of its own then gets this answer."),
        Some(open),
    ].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let seen = json!([read.value()["config"], own, others, wild]);
    // A lasting yes to add addresses is not one to delete records, nor to lead away what answers now or may.
    let (action, label) = if call.params["replaceDns"] == true {
        (format!("tunnel address replace {id}"), format!("Open any address through tunnel {name} and delete the DNS records it has"))
    } else if loses || everything || read.unread() || wild.is_none() {
        (format!("tunnel address change {id}"), format!("Change where any address leads, through tunnel {name}"))
    } else {
        (format!("tunnel address {id}"), format!("Open any new address through tunnel {name}"))
    };
    Ok(Ask { action, label, title: format!("Open {host} through tunnel {name}"), items, warning: Some(warning), seen, hour: None })
}

// ── Workers ──────────────────────────────────────────────────────────

/// "15, uploaded 2026-12-22, Email through Mailjet"
fn version_words(version: &Value) -> String {
    let day = version["metadata"]["created_on"].as_str().unwrap_or_default().chars().take(16).collect::<String>().replace('T', " ");
    let said = version["annotations"]["workers/message"].as_str().map(|text| format!(", {text}")).unwrap_or_default();
    format!("version {} of {day}{said}", version["number"])
}

fn rollback(verb: &str, call: &Call) -> Q {
    const LIVE_AT_ONCE: &str = "Everybody gets it at once.";
    if verb == "rollbackPages" {
        let (project, id) = (call.text("projectName")?, call.id("deploymentId")?);
        let base = format!("pages/projects/{}", js::encode_uri_component(project));
        let to = call.read_in_account(&format!("{base}/deployments/{id}"), "deployment")?;
        let now = call.read_in_account(&base, "Pages project")?;
        let live = &now.value()["canonical_deployment"];
        if live["id"] == id {
            return refuse("This deployment is the live one already. Nothing was changed.");
        }
        let words = |one: &Value| format!("{} of {}{}", plain(&one["short_id"]), one["created_on"].as_str().unwrap_or_default().chars().take(16).collect::<String>().replace('T', " "), one["deployment_trigger"]["metadata"]["commit_message"].as_str().filter(|text| !text.is_empty()).map(|text| format!(", {}", text.lines().next().unwrap_or_default())).unwrap_or_default());
        return Ok(Ask { action: format!("roll back pages {project}"), label: format!("Roll Pages project {project} back"), title: format!("Roll Pages project {project} back"), items: vec![format!("Now: {}", words(live)), format!("Then: {}", words(to.value()))], warning: Some(LIVE_AT_ONCE.into()), seen: live["id"].clone(), hour: None });
    }
    let (script, id) = (call.text("scriptName")?, call.id("versionId")?);
    let base = format!("workers/scripts/{}", js::encode_uri_component(script));
    let to = call.read_in_account(&format!("{base}/versions/{id}"), "version of this Worker")?;
    let deployments = call.read_in_account(&format!("{base}/deployments"), "Worker")?;
    let live = deployments.value()["deployments"][0]["versions"].clone();
    if live.as_array().is_some_and(|all| all.len() == 1 && all[0]["version_id"] == id) {
        return refuse("This version is the live one already. Nothing was changed.");
    }
    let now = live[0]["version_id"].as_str().filter(|id| id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).and_then(|id| call.read_in_account(&format!("{base}/versions/{id}"), "version").ok());
    let mut items = vec![];
    if let Some(now) = &now {
        items.push(format!("Now: {}", version_words(now.value())));
    }
    items.push(format!("Then: {}", version_words(to.value())));
    items.push("Databases, buckets and secrets stay as they are now.".into());
    if call.params["evenIfSecretsChanged"] == true {
        items.push("Also when its secrets were changed since that version.".into());
    }
    Ok(Ask { action: format!("roll back worker {script}"), label: format!("Roll Worker {script} back"), title: format!("Roll Worker {script} back"), items, warning: Some(LIVE_AT_ONCE.into()), seen: live, hour: None })
}

fn worker(verb: &str, call: &Call) -> Q {
    if verb == "deleteQueue" {
        let id = call.id("queueId")?;
        let now = call.read_in_account(&format!("queues/{id}"), "queue")?;
        let name = now.name("queue_name", id);
        return Ok(deletion("queue", name.clone(), vec![], "Messages that wait in it are lost. This cannot be undone.", &Now::Is(json!(name))));
    }
    let (script, name) = (call.text("scriptName")?, call.text("name")?);
    let secrets = call.read_in_account(&format!("workers/scripts/{}/secrets", js::encode_uri_component(script)), "Worker")?;
    let there = secrets.value().as_array().map(|all| all.iter().any(|one| one["name"] == name));
    let seen = Now::Is(json!(there));
    if verb == "deleteWorkerSecret" {
        if there == Some(false) {
            return refuse(format!("Worker {script} has no secret {name}. Nothing was changed."));
        }
        return Ok(deletion("secret", format!("{name} of Worker {script}"), vec![], "The Worker stops working if it needs it. The value cannot be read back.", &seen));
    }
    let (title, warning) = match there {
        Some(false) => (format!("Add secret {name} to Worker {script}"), None),
        _ => (format!("Replace secret {name} of Worker {script}"), Some("The value it has now is lost, and the live Worker gets the new one at once.".to_owned())),
    };
    Ok(Ask { action: format!("worker secret {script}"), label: format!("Set every secret of Worker {script}"), title, items: vec!["The new value is not shown here.".into()], warning, seen: seen.value().clone(), hour: None })
}

// ── Any request ──────────────────────────────────────────────────────

fn api_request(call: &Call) -> Q {
    let method = call.params["method"].as_str().unwrap_or("GET");
    if method == "GET" {
        return Err(No::Run);
    }
    let path = call.text("path")?.trim_start_matches('/');
    if !crate::plain_path(path) {
        return refuse(crate::ODD_PATH);
    }
    let path = if call.params["accountScoped"] == true { format!("accounts/{}/{path}", call.account()?) } else { path.to_owned() };
    if method == "DELETE" && crate::deletion::whole_thing(&path) {
        return refuse(crate::deletion::BY_ITS_METHOD);
    }
    let mut items = lines(&format!("{method} {path}"));
    if let Some(query) = call.params["query"].as_object().filter(|query| !query.is_empty()) {
        items.extend(lines(&format!("Query: {}", without_secrets(&Value::Object(query.clone())))));
    }
    if !call.params["body"].is_null() {
        items.push("Sends:".into());
        items.extend(lines(&serde_json::to_string_pretty(&without_secrets(&call.params["body"])).unwrap_or_default()));
    }
    Ok(Ask { action: "api".into(), label: "Send any request to Cloudflare, also one that deletes".into(), title: format!("Cloudflare API: {method} {path}"), items, warning: Some("This can change or delete anything the connection may reach. Approve it only if you know what it does.".into()), seen: Value::Null, hour: None })
}

/// Making a dashboard and adding to one runs; what somebody arranged is not taken away unasked.
fn dashboard(verb: &str, call: &Call) -> Q {
    if verb == "saveDashboard" && !crate::dashboards::replaces(call.params) {
        return Err(No::Run);
    }
    let id = call.text("dashboardId")?;
    let Some(now) = crate::dashboards::named(call.ctx, call.resource_id, id) else { return refuse(format!("There is no dashboard {id}. Nothing was changed.")) };
    let name = plain(&now["name"]);
    let (label, title) = if verb == "deleteDashboard" { ("Delete dashboards", format!("Delete the dashboard {name}")) } else { ("Lay dashboards out anew", format!("Lay the dashboard {name} out anew")) };
    Ok(Ask { action: verb.into(), label: label.into(), title, items: vec!["Nothing changes at Cloudflare.".into()], warning: None, seen: now["rows"].clone(), hour: Some("For one hour it may then do this with every dashboard of this Applet without asking.") })
}

fn set_deletion(call: &Call) -> Q {
    if call.params["allowed"] != true || crate::deletion::allowed(call.ctx, call.resource_id) {
        return Err(No::Run);
    }
    Ok(Ask {
        action: "allow deletion".into(), label: "Allow deleting buckets and databases".into(), title: "Allow deleting buckets and databases".into(),
        items: vec!["R2 buckets, D1 databases, KV namespaces and Hyperdrive configs.".into(), "Each deletion still asks for the name.".into()],
        warning: Some("What is deleted then cannot be brought back.".into()), seen: Value::Null, hour: None,
    })
}

fn set_account(call: &Call) -> Q {
    let id = call.id("accountId")?;
    let now = call.server["selectedAccountId"].as_str().unwrap_or_default();
    if now.is_empty() || now == id {
        return Err(No::Run);
    }
    Ok(Ask {
        action: "account".into(), label: "Switch the Cloudflare account".into(), title: format!("Switch to Cloudflare account {}", call.account_name(id)),
        items: vec![format!("Now: {}", call.account_name(now)), "This Applet and every agent then see and work in the other account.".into()], warning: None, seen: Value::Null, hour: None,
    })
}

// ── The check ────────────────────────────────────────────────────────

fn question(call: &Call, method: &str) -> Q {
    let (applet, verb) = method.split_once('.').unwrap_or_default();
    match (applet.trim_start_matches("@rightplace/cloudflare-"), verb) {
        ("core", "apiRequest") => api_request(call),
        ("core", "setAccount") => set_account(call),
        ("core", "setDeletionSetting") => set_deletion(call),
        ("core", "saveDashboard" | "deleteDashboard") => dashboard(verb, call),
        ("core", "uploadPrepared" | "uploadR2File") => storage(verb, call),
        ("workers", "rollbackWorker" | "rollbackPages") => rollback(verb, call),
        ("dns", "createDnsRecord") => create_record(call),
        ("dns", "updateDnsRecord") => update_record(call),
        ("dns", "deleteDnsRecord") => delete_record(call),
        ("dns", "changeDnsRecords") => change_records(call),
        ("dns", "updateZoneSetting") => zone_setting(call),
        ("dns", "purgeCache") => purge(call),
        ("dns", "saveRedirect" | "saveFirewallRule" | "deleteRule") => rule(verb, call),
        ("dns", "saveMailForward" | "deleteMailForward" | "addMailAddress" | "enableMailForwarding") => mail(verb, call),
        ("security", "createAccessApp" | "updateAccessApp" | "deleteAccessApp" | "createAccessPolicy" | "updateAccessPolicy" | "deleteAccessPolicy") => security(verb, call),
        ("storage", "deleteBucket" | "deleteObjects" | "deleteD1Database" | "queryD1" | "deleteKvNamespace" | "putKvValue" | "deleteKvKey" | "updateHyperdriveConfig" | "deleteHyperdriveConfig") => storage(verb, call),
        ("tunnels", "updateTunnelConfig" | "deleteTunnel") => tunnel(verb, call),
        ("tunnels", "saveTunnelAddress") => tunnel_address(call),
        ("workers", "putWorkerSecret" | "deleteWorkerSecret" | "deleteQueue") => worker(verb, call),
        // A marked method that is not here is a mistake of ours: it must not run unseen.
        _ => refuse("RightPlace does not know what this would do, so it does not run."),
    }
}

/// What the manifest marks with `approvalAuthenticate`: the person types the name and proves to the
/// system who they are (owner, 2026-12-28). `whole` has compared the name with Cloudflare's.
const WHOLE: [&str; 4] = ["deleteBucket", "deleteD1Database", "deleteKvNamespace", "deleteHyperdriveConfig"];

pub(crate) fn names_a_whole_thing(method: &str) -> bool {
    method.strip_prefix("@rightplace/cloudflare-storage.").is_some_and(|verb| WHOLE.contains(&verb))
}

/// `{method, params, caller: {kind, once}}`, and `ended` once an approved call is over. An agent is asked
/// about each call. Another Applet that works for the person is asked about once for each `action`,
/// and only where there is something to warn of.
pub fn check(ctx: &Ctx, params: Value) -> Result<Value, MethodError> {
    if !params["ended"].is_null() {
        return Ok(ended(&params["ended"]));
    }
    let (given, method) = (&params["params"], params["method"].as_str().unwrap_or_default());
    let refused = |reason: &str| Ok(json!({ "answer": "refuse", "reason": reason }));
    let Some(resource_id) = given["resourceId"].as_str().filter(|id| !id.is_empty()) else { return refused("resourceId is required") };
    // RightPlace shows the person the name of the Resource the call belongs to.
    if ctx.resource_id.as_deref().is_some_and(|selected| selected != resource_id) {
        return refused("resourceId names another Resource than the one this call belongs to.");
    }
    let connection = || cf::op(ctx, "cloudServers.connection", json!({ "resourceId": resource_id }));
    let server = connection()?;
    if server.is_null() {
        return refused("This Applet has no Cloudflare connection.");
    }
    let call = Call { ctx, resource_id, params: given, server, began: crate::now() };
    let ask = match question(&call, method) {
        Err(No::Run) => return Ok(json!({ "answer": "run" })),
        Err(No::Refuse(reason)) => return refused(&reason),
        Ok(ask) => ask,
    };
    let for_an_applet = params["caller"]["kind"] == "applet";
    if for_an_applet && ask.warning.is_none() {
        return Ok(json!({ "answer": "run" }));
    }
    // A domain, or an address written out, says itself which account it is in.
    let selected = !method.starts_with("@rightplace/cloudflare-dns.") && (!method.ends_with(".apiRequest") || given["accountScoped"] == true);
    let which = |server: &Value| format!("{}/{}", plain(&server["id"]), if selected { plain(&server["selectedAccountId"]) } else { String::new() });
    let account = if selected && !method.ends_with(".setAccount") { call.server["selectedAccountId"].as_str().map(|id| call.account_name(id)) } else { None };
    // The method reads the account again: it must still be the one the question is about.
    if which(&connection()?) != which(&call.server) {
        return refused("The Cloudflare account was switched in the meantime. Nothing was changed.");
    }
    // `once`: a RightPlace that lets nobody keep this yes.
    let mut answer = asked(ask, account, &which(&call.server), for_an_applet && params["caller"]["once"] != true);
    if names_a_whole_thing(method) {
        answer["typeName"] = given["name"].clone();
    }
    Ok(answer)
}

fn asked(ask: Ask, account: Option<String>, which: &str, lasts: bool) -> Value {
    let place = account.map(|name| format!(" in Cloudflare account {name}")).unwrap_or_default();
    let whole = format!("{}{place}", ask.title);
    let (mut title, label) = (visible(&whole), visible(&ask.label));
    let mut items = ask.items;
    if title.chars().count() > TITLE {
        items.splice(0..0, lines(&whole));
        title = format!("{}…", title.chars().take(TITLE - 1).collect::<String>());
    }
    let mut notes = Vec::new();
    // Before the yes RightPlace shows nothing of what a lasting one covers.
    if lasts {
        notes.push(format!("If you approve, this Applet may do this from now on without asking: {label}{}.", visible(&place)));
    }
    if visible(&whole) != whole || items.iter().any(|item| visible(item) != *item) {
        notes.push("This text contains characters that cannot be seen or that change the reading direction. They are written out as \\u{…}.".into());
    }
    let mut shown: Vec<String> = items.iter().map(|item| visible(item)).flat_map(|item| if item.chars().count() <= 300 { vec![item] } else { lines(&item) }).collect();
    let total = shown.len();
    if total > LINES {
        shown.truncate(LINES - 1);
        shown.push(format!("… and {} more lines that do not fit here", total - (LINES - 1)));
        notes.push("This is too long to be shown whole.".into());
    }
    notes.extend(ask.warning);
    let mut answer = json!({
        "answer": "ask", "actionLabel": label, "title": title, "items": shown, "itemCount": shown.len(),
        // Another connection or account is another action and another state: the yes was not for that.
        "action": format!("{} @{which}", ask.action), "state": json!([which, ask.seen]).to_string(),
    });
    if !notes.is_empty() {
        answer["warning"] = json!(notes.join(" "));
    }
    if let Some(note) = ask.hour {
        answer["hour"] = json!(true);
        answer["hourNote"] = json!(note);
    }
    answer
}

/// Whether an approved call did what it said. Only the cases RightPlace cannot see itself.
fn ended(ended: &Value) -> Value {
    // The request left, and no answer of Cloudflare came back.
    let lost = |message: &Value| {
        let message = message.as_str().unwrap_or_default();
        ["outcome may be unknown", "HTTP transport failed", "HTTP request failed", "Failed to read response body", "(502)", "(504)", "(520)", "(521)", "(522)", "(523)", "(524)"].iter().any(|sign| message.contains(sign))
    };
    let unknown = |note: &str| json!({ "answer": "unknown", "note": note });
    let unanswered = || unknown("Cloudflare did not answer. Look there before it is tried again.");
    let failed: Vec<&Value> = ended["answer"]["failed"].as_array().into_iter().flatten().collect();
    if failed.iter().any(|one| lost(&one["message"])) {
        return unanswered();
    }
    if !failed.is_empty() {
        let names = failed.iter().map(|one| visible(&plain(&one["key"]))).collect::<Vec<_>>().join(", ");
        return json!({ "answer": "failed", "note": format!("{} not deleted: {names}", count(failed.len(), "file")).chars().take(LINE).collect::<String>() });
    }
    let error = &ended["error"];
    if lost(&error["message"]) || error["details"]["transport"]["outcome"] == "unknown" {
        return unanswered();
    }
    // RightPlace writes words of its own in front.
    let statement = error["message"].as_str().and_then(|message| message.split_once("D1 statement ")?.1.split(' ').next()?.parse::<usize>().ok());
    if statement.is_some_and(|n| n > 1) {
        return unknown("One statement failed; those before it may have run.");
    }
    json!({ "answer": "run" })
}
