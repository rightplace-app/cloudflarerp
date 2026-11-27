//! Port of `shared/cloudflare/lib/api.ts` (`cfApi`, `getResourceConfig`) and
//! of the host calls `src/lib/connection.ts` makes. Every host access is the
//! operation `host-ctx.ts` sent for the same call, with the same params:
//! `http.requestAuthed`, `http.request`, `resource.setConfig`,
//! `connection.markStatus`, `contentCache.clear`, `credentials.deleteResource`,
//! `eventEmit`, and `core.invoke` for `ctx.invoke("cmd_*")`.
//!
//! `cfApi` failures keep what the TypeScript `CfApiError` carried that the
//! methods read (`status`), so `e instanceof CfApiError && e.status === 403`
//! has a counterpart.

use crate::js;
use crate::APPLET_ID;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

/// A thrown value: its `message`, the `CfApiError` status when it was one,
/// and the host operation's code when a host call failed.
#[derive(Debug, Clone)]
pub struct Thrown {
    pub message: String,
    pub cf_status: Option<f64>,
    pub code: Option<String>,
}

impl Thrown {
    pub fn error(message: impl Into<String>) -> Self {
        Self { message: message.into(), cf_status: None, code: None }
    }
    fn cf(message: impl Into<String>, status: f64) -> Self {
        Self { message: message.into(), cf_status: Some(status), code: None }
    }
    /// `e instanceof CfApiError && (e.status === 401 || e.status === 403)`
    pub fn is_auth_failure(&self) -> bool {
        matches!(self.cf_status, Some(s) if s == 401.0 || s == 403.0)
    }
}

impl From<MethodError> for Thrown {
    fn from(error: MethodError) -> Self {
        Self { message: error.message, cf_status: None, code: error.code }
    }
}

impl From<rp_applet_guest::OpError> for Thrown {
    fn from(error: rp_applet_guest::OpError) -> Self {
        Self { message: error.message, cf_status: None, code: Some(error.code) }
    }
}

impl From<Thrown> for MethodError {
    fn from(thrown: Thrown) -> Self {
        Self { code: thrown.code, message: thrown.message, details: None }
    }
}

pub type T<V = Value> = Result<V, Thrown>;

/// One host operation; the reply as JavaScript holds it after JSON decoding.
pub fn op(ctx: &Ctx, name: &str, params: Value) -> T {
    Ok(js::normalize(ctx.op(name, params)?))
}

/// `{ ...fields, appletId, manifestId }`
fn with_identity(mut fields: Map<String, Value>) -> Value {
    fields.insert("appletId".into(), json!(APPLET_ID));
    fields.insert("manifestId".into(), json!(APPLET_ID));
    Value::Object(fields)
}

/// `ctx.invoke(cmd, args)`, through the `core.invoke` command bridge.
pub fn invoke(ctx: &Ctx, cmd: &str, args: Value) -> T {
    op(ctx, "core.invoke", json!({ "cmd": cmd, "args": args }))
}

/// `ctx.sdk.resource.setConfig(resourceId, partial)`
pub fn set_config(ctx: &Ctx, resource_id: &str, partial: Value) -> T<()> {
    let mut fields = Map::new();
    fields.insert("resourceId".into(), json!(resource_id));
    fields.insert("partial".into(), partial);
    op(ctx, "resource.setConfig", with_identity(fields))?;
    Ok(())
}

/// `ctx.sdk.connection.markStatus(opts)`
pub fn mark_status(ctx: &Ctx, opts: Map<String, Value>) -> T<()> {
    op(ctx, "connection.markStatus", with_identity(opts))?;
    Ok(())
}

/// `logActivity`: `ctx.events.emit("activity.log", ...)`, best effort.
pub fn log_activity(ctx: &Ctx, resource_id: &str, message: &str) {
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

/// `JSON.parse(text)` with JavaScript's coercion of the argument.
pub fn json_parse(text: Option<&Value>) -> Option<Value> {
    let source = match text {
        None => return None,
        Some(Value::String(s)) => s.clone(),
        Some(other) => js::string(Some(other)),
    };
    serde_json::from_str::<Value>(&source).ok().map(js::normalize)
}

// ---------------------------------------------------------------------------
// getResourceConfig

/// `getResourceConfig(ctx, resourceId)`: `cmd_get_resource`, then
/// `parseConfig`. The value may be anything `JSON.parse` returned.
pub fn get_resource_config(ctx: &Ctx, resource_id: &str) -> T {
    let resource = invoke(ctx, "cmd_get_resource", json!({ "id": resource_id }))?;
    let config = js::prop(Some(&resource), "configJson");
    if !js::truthy(config) {
        return Ok(json!({}));
    }
    Ok(json_parse(config).unwrap_or_else(|| json!({})))
}

/// `cfg.<key>`: reading from `null` throws, as in JavaScript.
pub fn cfg_get<'a>(cfg: &'a Value, key: &str) -> T<Option<&'a Value>> {
    Ok(js::prop_strict(Some(cfg), key)?)
}

// ---------------------------------------------------------------------------
// cfApi

pub struct Req {
    pub method: String,
    pub path: String,
    /// The `query` entries whose value is not `undefined`, as `String(value)`.
    pub query: Vec<(String, String)>,
    pub body: Option<Value>,
}

impl Req {
    pub fn get(path: impl Into<String>) -> Self {
        Self { method: "GET".into(), path: path.into(), query: Vec::new(), body: None }
    }
    pub fn per_page(mut self, n: u32) -> Self {
        self.query.push(("per_page".into(), n.to_string()));
        self
    }
}

fn build_path(req: &Req) -> String {
    if req.query.is_empty() {
        return req.path.clone();
    }
    let pairs: Vec<String> =
        req.query.iter().map(|(k, v)| format!("{}={}", js::encode_uri_component(k), js::encode_uri_component(v))).collect();
    format!("{}{}{}", req.path, if req.path.contains('?') { "&" } else { "?" }, pairs.join("&"))
}

fn send(ctx: &Ctx, resource_id: &str, req: &Req) -> T {
    let mut fields = Map::new();
    fields.insert("resourceId".into(), json!(resource_id));
    fields.insert("method".into(), json!(req.method));
    fields.insert("path".into(), json!(build_path(req)));
    if let Some(body) = &req.body {
        fields.insert("body".into(), json!(js::stringify(body)));
        fields.insert("headers".into(), json!({ "Content-Type": "application/json" }));
    }
    op(ctx, "http.requestAuthed", with_identity(fields))
}

/// `Number(value)` for a header value.
fn to_number(v: &Value) -> f64 {
    let s = match v {
        Value::Number(n) => return n.as_f64().unwrap_or(f64::NAN),
        Value::Bool(b) => return f64::from(u8::from(*b)),
        Value::Null => return 0.0,
        Value::String(s) => js::trim(s),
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

fn wait(ms: f64) {
    let mut remaining = if ms.is_nan() { 0.0 } else { ms };
    while remaining > 0.0 {
        let step = remaining.min(100.0);
        rp_applet_guest::sleep_ms(step.ceil() as u32);
        remaining -= step;
    }
}

/// `cfApi`: the envelope's `result` (`None` is `undefined`). Retries once on
/// 429.
pub fn cf_api(ctx: &Ctx, resource_id: &str, req: &Req) -> T<Option<Value>> {
    let mut res = send(ctx, resource_id, req)?;
    let status_429 = |res: &Value| js::prop(Some(res), "status").and_then(Value::as_f64) == Some(429.0);
    if status_429(&res) {
        let headers = js::prop_strict(Some(&res), "headers")?;
        let header = |name: &str| match js::prop_strict(headers, name) {
            Ok(Some(v)) if !v.is_null() => Ok(Some(v.clone())),
            Ok(_) => Ok(None),
            Err(e) => Err(e),
        };
        let retry_after = match header("retry-after")? {
            Some(v) => to_number(&v),
            None => header("Retry-After")?.map(|v| to_number(&v)).unwrap_or(1.0),
        };
        let seconds = if retry_after.is_nan() { f64::NAN } else { retry_after.max(0.0).min(5.0) };
        wait(seconds * 1000.0);
        res = send(ctx, resource_id, req)?;
        if status_429(&res) {
            return Err(Thrown::cf("Cloudflare rate limit hit (1200 requests / 5 min). Wait a moment and retry.", 429.0));
        }
    }
    let status = js::prop(Some(&res), "status");
    let status_text = js::string(status);
    let status_num = status.and_then(Value::as_f64).unwrap_or(f64::NAN);
    let body = js::prop(Some(&res), "body");
    let head = || match body {
        Some(Value::String(text)) => js::slice_utf16(text, 240),
        other => js::string(other),
    };
    let envelope = match json_parse(body) {
        Some(v) => v,
        None => {
            return Err(Thrown::cf(
                format!("Cloudflare API {} {} returned non-JSON ({}): {}", req.method, req.path, status_text, head()),
                status_num,
            ))
        }
    };
    if !envelope.is_object() {
        return Err(Thrown::cf(format!("Cloudflare API returned an invalid envelope ({status_text})"), status_num));
    }
    if !js::truthy(js::prop(Some(&res), "ok")) || envelope.get("success") != Some(&Value::Bool(true)) {
        let first = js::prop(js::prop(Some(&envelope), "errors"), "0");
        let message = match js::prop(first, "message") {
            None | Some(Value::Null) => format!("Cloudflare API error ({status_text})"),
            some => js::string(some),
        };
        return Err(Thrown::cf(message, status_num));
    }
    Ok(envelope.get("result").cloned())
}
