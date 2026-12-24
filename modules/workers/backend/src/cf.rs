//! Cloudflare v4 helper of the TypeScript `shared/cloudflare/lib/api.ts`
//! (`cfApi`, `cfApiAll`, `acctPath`, `getResourceConfig`) plus the content
//! cache and activity helpers each method file carried. Every host access is
//! the operation `host-ctx.ts` sent for the same `ctx.sdk` call, with the
//! same params (`http.requestAuthed`, `contentCache.*`, `eventEmit`,
//! `core.invoke` of `cmd_get_resource`).

use crate::APPLET_ID;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub(crate) type R = Result<Value, MethodError>;

// ---------------------------------------------------------------------------
// JavaScript semantics the TypeScript relied on.

/// JavaScript truthiness of a JSON value (an absent value is `Null`).
pub(crate) fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `String(value)` for the values a method interpolates into a message.
pub(crate) fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_owned(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(|i| if i.is_null() { String::new() } else { js_string(i) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// `encodeURIComponent`.
pub(crate) fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `text.slice(0, 240)`, counted in UTF-16 code units.
fn head(text: &str) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > 240 {
            break;
        }
        out.push(c);
    }
    out
}

/// `Number(text)` for a header value.
fn js_number(v: &Value) -> f64 {
    let s = match v {
        Value::Number(n) => return n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => s.trim(),
        _ => return f64::NAN,
    };
    if s.is_empty() {
        return 0.0;
    }
    match s {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if !s.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.' | b'e' | b'E')) {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

/// Wait for `ms` (the guest SDK sleeps at most 100 ms per call).
fn wait(ms: f64) {
    let mut remaining = if ms.is_nan() { 0.0 } else { ms };
    while remaining > 0.0 {
        let step = remaining.min(100.0);
        rp_applet_guest::sleep_ms(step.ceil() as u32);
        remaining -= step;
    }
}

pub(crate) fn str_param(params: &Value, key: &str) -> Result<String, MethodError> {
    match params.get(key) {
        Some(Value::String(s)) => Ok(s.clone()),
        _ => Err(MethodError::invalid(format!("{key} must be a string"))),
    }
}

// ---------------------------------------------------------------------------
// cfApi

/// A `CfRequest`. `query` holds the entries whose value is not `undefined`,
/// already as `String(value)`.
pub(crate) struct Req {
    pub(crate) method: &'static str,
    pub(crate) path: String,
    pub(crate) query: Vec<(String, String)>,
    pub(crate) body: Option<Value>,
    pub(crate) raw_body: Option<String>,
    pub(crate) raw_response: bool,
}

impl Req {
    pub(crate) fn new(method: &'static str, path: impl Into<String>) -> Self {
        Self { method, path: path.into(), query: Vec::new(), body: None, raw_body: None, raw_response: false }
    }
    pub(crate) fn get(path: impl Into<String>) -> Self {
        Self::new("GET", path)
    }
    pub(crate) fn body(mut self, body: Value) -> Self {
        self.body = Some(body);
        self
    }
    pub(crate) fn query(mut self, key: &str, value: impl ToString) -> Self {
        self.query.push((key.to_owned(), value.to_string()));
        self
    }
}

fn build_path(path: &str, query: &[(String, String)]) -> String {
    if query.is_empty() {
        return path.to_owned();
    }
    let pairs: Vec<String> = query.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect();
    format!("{path}{}{}", if path.contains('?') { "&" } else { "?" }, pairs.join("&"))
}

struct Resp {
    status: i64,
    ok: bool,
    headers: Value,
    body: String,
}

/// Ids are written into the path, so one must not be able to change what the path names: Core collapses `..`
/// (also spelled `%2e`) before it sends, and `?` or `#` would end the path early.
pub(crate) fn plain_path(path: &str) -> Result<(), MethodError> {
    let odd = path.chars().any(|c| c.is_control() || matches!(c, '?' | '#' | '\\'));
    let climbs = path.split('/').any(|part| matches!(part.to_ascii_lowercase().replace("%2e", ".").trim(), "." | ".."));
    if odd || climbs {
        return Err(MethodError::invalid("an id or name contains characters that a Cloudflare path cannot carry"));
    }
    Ok(())
}

fn send(ctx: &Ctx, resource_id: &str, req: &Req, query: &[(String, String)]) -> Result<Resp, MethodError> {
    let body: Option<String> = match (&req.raw_body, &req.body) {
        (Some(raw), _) => Some(raw.clone()),
        (None, Some(value)) => Some(serde_json::to_string(value).map_err(|e| MethodError::new(e.to_string()))?),
        (None, None) => None,
    };
    let mut params = Map::new();
    params.insert("resourceId".into(), json!(resource_id));
    params.insert("method".into(), json!(req.method));
    plain_path(&req.path)?;
    params.insert("path".into(), json!(build_path(&req.path, query)));
    if let Some(body) = &body {
        params.insert("body".into(), json!(body));
        let content_type = if req.raw_body.is_some() { "text/plain" } else { "application/json" };
        params.insert("headers".into(), json!({ "Content-Type": content_type }));
    }
    params.insert("appletId".into(), json!(APPLET_ID));
    params.insert("manifestId".into(), json!(APPLET_ID));
    let reply = ctx.op("http.requestAuthed", Value::Object(params))?;
    Ok(Resp {
        status: reply.get("status").and_then(Value::as_i64).unwrap_or(0),
        ok: reply.get("ok").is_some_and(truthy),
        headers: reply.get("headers").cloned().unwrap_or(Value::Null),
        body: reply.get("body").and_then(Value::as_str).unwrap_or_default().to_owned(),
    })
}

/// `envelope.errors?.[0]?.message` (the error code is not surfaced).
fn first_error(envelope: &Value) -> Value {
    envelope.get("errors").and_then(|e| e.get(0)).and_then(|f| f.get("message")).cloned().unwrap_or(Value::Null)
}

fn message_or(message: Value, default: String) -> MethodError {
    MethodError::new(if message.is_null() { default } else { js_string(&message) })
}

/// `cfApi`: the `result` of a Cloudflare v4 call. Retries once on 429.
pub(crate) fn cf_api(ctx: &Ctx, resource_id: &str, req: &Req) -> R {
    let mut res = send(ctx, resource_id, req, &req.query)?;
    if res.status == 429 {
        let retry = res
            .headers
            .get("retry-after")
            .filter(|v| !v.is_null())
            .or_else(|| res.headers.get("Retry-After").filter(|v| !v.is_null()))
            .map(js_number)
            .unwrap_or(1.0);
        // Math.min(Math.max(retryAfter, 0), 5) * 1000; NaN stays NaN.
        let seconds = if retry.is_nan() { f64::NAN } else { retry.max(0.0).min(5.0) };
        wait(seconds * 1000.0);
        res = send(ctx, resource_id, req, &req.query)?;
        if res.status == 429 {
            return Err(MethodError::new("Cloudflare rate limit hit (1200 requests / 5 min). Wait a moment and retry."));
        }
    }

    if req.raw_response {
        if !res.ok {
            return Err(MethodError::new(format!(
                "Cloudflare API {} {} returned {}: {}",
                req.method,
                req.path,
                res.status,
                head(&res.body)
            )));
        }
        return Ok(Value::String(res.body));
    }

    let envelope: Value = serde_json::from_str(&res.body).map_err(|_| {
        MethodError::new(format!(
            "Cloudflare API {} {} returned non-JSON ({}): {}",
            req.method,
            req.path,
            res.status,
            head(&res.body)
        ))
    })?;
    if !envelope.is_object() {
        return Err(MethodError::new(format!("Cloudflare API returned an invalid envelope ({})", res.status)));
    }
    if !res.ok || envelope.get("success") != Some(&Value::Bool(true)) {
        let message = first_error(&envelope);
        return Err(message_or(message, format!("Cloudflare API error ({})", res.status)));
    }
    Ok(envelope.get("result").cloned().unwrap_or(Value::Null))
}

/// `cfApiAll`: page-number pagination, flattened.
pub(crate) fn cf_api_all(ctx: &Ctx, resource_id: &str, req: &Req) -> Result<Vec<Value>, MethodError> {
    // Some lists take less than 50 (Pages projects takes 10): the request says so.
    let asked = req.query.iter().find(|(key, _)| key == "per_page").and_then(|(_, value)| value.parse::<u64>().ok());
    let per_page = asked.unwrap_or(50);
    let mut items: Vec<Value> = Vec::new();
    for page in 1..=40u64 {
        let mut query = req.query.clone();
        query.push(("page".into(), page.to_string()));
        if asked.is_none() {
            query.push(("per_page".into(), per_page.to_string()));
        }
        let res = send(ctx, resource_id, req, &query)?;
        if !res.ok && res.status != 429 {
            let envelope: Option<Value> = serde_json::from_str(&res.body).ok();
            let message = envelope.as_ref().map(first_error).unwrap_or(Value::Null);
            return Err(message_or(message, format!("Cloudflare API error ({})", res.status)));
        }
        let envelope: Value = serde_json::from_str(&res.body)
            .map_err(|_| MethodError::new(format!("Cloudflare API returned non-JSON ({}): {}", res.status, head(&res.body))))?;
        if envelope.is_null() {
            return Err(MethodError::new("Cannot read properties of null (reading 'success')"));
        }
        if !envelope.get("success").is_some_and(truthy) {
            let message = first_error(&envelope);
            return Err(message_or(message, "Cloudflare API error".to_owned()));
        }
        let page_items: Vec<Value> = match envelope.get("result") {
            Some(Value::Array(rows)) => rows.clone(),
            _ => Vec::new(),
        };
        let count = page_items.len() as u64;
        items.extend(page_items);
        // `result_info?.total_pages`: undefined when absent; null compares as 0.
        match envelope.get("result_info").and_then(|info| info.get("total_pages")) {
            None => {
                if count < per_page {
                    break;
                }
            }
            Some(Value::Null) => break,
            Some(Value::Number(n)) => {
                if (page as f64) >= n.as_f64().unwrap_or(f64::NAN) {
                    break;
                }
            }
            Some(Value::String(s)) => {
                if (page as f64) >= js_number(&Value::String(s.clone())) {
                    break;
                }
            }
            Some(_) => {}
        }
    }
    Ok(items)
}

// ---------------------------------------------------------------------------
// Account path from the resource config.

/// `acctPath`: `accounts/{defaultAccountId}/<suffix>`, read live from the
/// resource row (`ctx.invoke("cmd_get_resource", { id })` on the Node path, here
/// through the `core.invoke` command bridge).
pub(crate) fn acct_path(ctx: &Ctx, resource_id: &str, suffix: &str) -> Result<String, MethodError> {
    let connection = ctx.op("cloudServers.connection", json!({ "resourceId": resource_id }))?;
    let id = connection.get("selectedAccountId").cloned().unwrap_or(Value::Null);
    if !truthy(&id) {
        return Err(MethodError::new(
            "No Cloudflare account selected — open the Cloudflare applet and pick an account (defaultAccountId missing from resource config).",
        ));
    }
    Ok(format!("accounts/{}/{}", js_string(&id), suffix))
}

// ---------------------------------------------------------------------------
// Content cache

pub(crate) fn cache_sync(ctx: &Ctx, resource_id: &str, table: &str, items: Vec<Value>) -> Result<(), MethodError> {
    ctx.op(
        "contentCache.sync",
        json!({
            "resourceId": resource_id,
            "table": table,
            "items": items,
            "primaryKey": "id",
            "appletId": APPLET_ID,
            "manifestId": APPLET_ID,
        }),
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Activity log (best effort)

pub(crate) fn log_activity(ctx: &Ctx, resource_id: &str, message: &str) {
    let _ = ctx.op(
        "eventEmit",
        json!({
            "name": "activity.log",
            "payload": { "resourceId": resource_id, "message": message, "severity": "info" },
            "appletId": APPLET_ID,
            "manifestId": APPLET_ID,
        }),
    );
}
