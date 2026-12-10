//! The JavaScript value semantics the TypeScript methods relied on, over
//! `serde_json::Value` (`None` stands for `undefined`): truthiness, `??`,
//! optional property access, `String(x)` / template interpolation,
//! `Object.entries` order, `JSON.stringify`, JavaScript number identity,
//! `String.prototype.trim`, `encodeURIComponent` and the `Date` conversions
//! the methods use. Engine errors carry the V8 (Node) wording, since the
//! TypeScript ran in the Node sidecar.

use rp_applet_guest::MethodError;
use serde_json::{Map, Number, Value};

/// JavaScript truthiness.
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `value ?? fallback`.
pub fn or(value: Option<&Value>, fallback: Value) -> Value {
    match value {
        None | Some(Value::Null) => fallback,
        Some(v) => v.clone(),
    }
}

/// `value?.[key]`: an object member or an array element; `undefined` for
/// anything else (a primitive has none of the keys these methods read).
pub fn prop<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    match value? {
        Value::Object(map) => map.get(key),
        Value::Array(items) => array_index(key).and_then(|i| items.get(i)),
        _ => None,
    }
}

/// `value.key` without optional chaining: reading from `null`/`undefined`
/// throws, as in JavaScript.
pub fn prop_strict<'a>(value: Option<&'a Value>, key: &str) -> Result<Option<&'a Value>, MethodError> {
    match value {
        None => Err(type_error(&format!("Cannot read properties of undefined (reading '{key}')"))),
        Some(Value::Null) => Err(type_error(&format!("Cannot read properties of null (reading '{key}')"))),
        Some(_) => Ok(prop(value, key)),
    }
}

/// A JavaScript `TypeError` thrown by the engine on a malformed value.
pub fn type_error(message: &str) -> MethodError {
    MethodError::new(message)
}

/// The elements of `value` for `<expr>.<method>(...)`: an array's items;
/// `undefined`/`null` and other values throw as V8 does (`expr` is the source
/// text V8 names in "is not a function").
pub fn array<'a>(value: Option<&'a Value>, expr: &str, method: &str) -> Result<&'a [Value], MethodError> {
    match value {
        Some(Value::Array(items)) => Ok(items),
        None => Err(type_error(&format!("Cannot read properties of undefined (reading '{method}')"))),
        Some(Value::Null) => Err(type_error(&format!("Cannot read properties of null (reading '{method}')"))),
        Some(_) => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// `String(value)` and `${value}`.
pub fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => number_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => join(items.iter().map(Some), ","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// `Array.prototype.join`: `null` and `undefined` elements become "".
pub fn join<'a>(items: impl Iterator<Item = Option<&'a Value>>, separator: &str) -> String {
    items
        .map(|item| match item {
            None | Some(Value::Null) => String::new(),
            other => string(other),
        })
        .collect::<Vec<_>>()
        .join(separator)
}

/// `Number.prototype.toString()` (ECMA-262 Number::toString, radix 10).
pub fn number_string(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f == 0.0 {
        return "0".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    // `{:e}` gives the shortest round-trip digits, as JavaScript uses.
    let sci = format!("{:e}", f.abs());
    let (mantissa, exponent) = sci.split_once('e').expect("exponent form");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().expect("exponent") + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let sign = if e < 0 { '-' } else { '+' };
        if k == 1 {
            format!("{digits}e{sign}{}", e.abs())
        } else {
            format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], e.abs())
        }
    };
    if f < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

/// The canonical array index a property key names, if any.
fn array_index(key: &str) -> Option<usize> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) || !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    key.parse::<u32>().ok().filter(|i| *i < u32::MAX).map(|i| i as usize)
}

/// `Object.entries(value)` for an object or array, in JavaScript order:
/// array-index keys ascending, then the others in insertion order.
pub fn entries(value: &Value) -> Vec<(String, &Value)> {
    match value {
        Value::Object(map) => {
            let mut indexed: Vec<(usize, &String, &Value)> = Vec::new();
            let mut named: Vec<(String, &Value)> = Vec::new();
            for (key, v) in map {
                match array_index(key) {
                    Some(i) => indexed.push((i, key, v)),
                    None => named.push((key.clone(), v)),
                }
            }
            indexed.sort_by_key(|(i, _, _)| *i);
            indexed.into_iter().map(|(_, k, v)| (k.clone(), v)).chain(named).collect()
        }
        Value::Array(items) => items.iter().enumerate().map(|(i, v)| (i.to_string(), v)).collect(),
        _ => Vec::new(),
    }
}

/// The value as a JavaScript program holds it after `JSON.parse`: every
/// number is a double, written back the way `JSON.stringify` writes it.
pub fn normalize(value: Value) -> Value {
    match value {
        Value::Number(n) => Value::Number(js_number(&n)),
        Value::Array(items) => Value::Array(items.into_iter().map(normalize).collect()),
        Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (k, normalize(v))).collect::<Map<_, _>>()),
        other => other,
    }
}

fn js_number(n: &Number) -> Number {
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() == 0.0 && f.is_finite() {
        let text = number_string(f);
        if let Ok(i) = text.parse::<i64>() {
            return Number::from(i);
        }
        if let Ok(u) = text.parse::<u64>() {
            return Number::from(u);
        }
    }
    Number::from_f64(f).unwrap_or_else(|| Number::from(0))
}

/// `JSON.stringify(value)`.
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    write_json(&mut out, value);
    out
}

fn write_json(out: &mut String, value: &Value) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.is_finite() => out.push_str(&number_string(f)),
            _ => out.push_str("null"),
        },
        Value::String(s) => out.push_str(&serde_json::to_string(s).expect("string serializes")),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(out, item);
            }
            out.push(']');
        }
        Value::Object(_) => {
            out.push('{');
            for (i, (key, item)) in entries(value).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(&key).expect("string serializes"));
                out.push(':');
                write_json(out, item);
            }
            out.push('}');
        }
    }
}

/// `text.slice(0, count)`, counted in UTF-16 code units. A cut through a
/// surrogate pair keeps the whole character (a Rust string cannot hold the
/// lone surrogate JavaScript would leave).
pub fn slice_utf16(text: &str, count: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in text.chars() {
        if units >= count {
            break;
        }
        units += c.len_utf16();
        out.push(c);
    }
    out
}


/// `String.prototype.trim`: ECMAScript WhiteSpace and LineTerminator.
pub fn trim(text: &str) -> &str {
    fn space(c: char) -> bool {
        matches!(c, '\u{9}' | '\u{a}' | '\u{b}' | '\u{c}' | '\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    }
    text.trim_matches(space)
}

/// `encodeURIComponent`.
pub fn encode_uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Days since 1970-01-01 of a proleptic Gregorian date.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `new Date(text).getTime()` for the ECMAScript date-time string format
/// (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, optionally `THH:mm`, `:ss`, `.sss` and
/// `Z` or `±HH:mm`; also `±YYYYYY`). `NaN` for anything else. A date-time
/// without an offset is local time in JavaScript; a portable module has no
/// time zone, so it is read as UTC.
pub fn parse_date(text: &str) -> f64 {
    fn num(s: &[u8], from: usize, len: usize) -> Option<i64> {
        let part = s.get(from..from + len)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    }
    let s = text.as_bytes();
    let (year, mut i) = match s.first() {
        Some(b'+') | Some(b'-') => {
            let y = match num(s, 1, 6) {
                Some(y) => y,
                None => return f64::NAN,
            };
            if s[0] == b'-' && y == 0 {
                return f64::NAN;
            }
            (if s[0] == b'-' { -y } else { y }, 7)
        }
        _ => match num(s, 0, 4) {
            Some(y) => (y, 4),
            None => return f64::NAN,
        },
    };
    let (mut month, mut day) = (1, 1);
    if s.get(i) == Some(&b'-') {
        month = match num(s, i + 1, 2) {
            Some(v) => v,
            None => return f64::NAN,
        };
        i += 3;
        if s.get(i) == Some(&b'-') {
            day = match num(s, i + 1, 2) {
                Some(v) => v,
                None => return f64::NAN,
            };
            i += 3;
        }
    }
    let (mut hour, mut minute, mut second, mut millis, mut offset) = (0, 0, 0, 0.0, 0i64);
    if s.get(i) == Some(&b'T') {
        hour = match num(s, i + 1, 2) {
            Some(v) => v,
            None => return f64::NAN,
        };
        if s.get(i + 3) != Some(&b':') {
            return f64::NAN;
        }
        minute = match num(s, i + 4, 2) {
            Some(v) => v,
            None => return f64::NAN,
        };
        i += 6;
        if s.get(i) == Some(&b':') {
            second = match num(s, i + 1, 2) {
                Some(v) => v,
                None => return f64::NAN,
            };
            i += 3;
            if s.get(i) == Some(&b'.') {
                let start = i + 1;
                let mut end = start;
                while s.get(end).is_some_and(u8::is_ascii_digit) {
                    end += 1;
                }
                if end == start {
                    return f64::NAN;
                }
                let digits = std::str::from_utf8(&s[start..end]).unwrap_or("0");
                let padded: String = digits.chars().chain("000".chars()).take(3).collect();
                millis = padded.parse::<f64>().unwrap_or(0.0);
                i = end;
            }
        }
        match s.get(i) {
            Some(b'Z') => i += 1,
            Some(b'+') | Some(b'-') => {
                let sign = if s[i] == b'-' { -1 } else { 1 };
                // `±HH:mm`, or `±HHmm` as V8 also reads it.
                let colon = s.get(i + 3) == Some(&b':');
                let (h, m) = match (num(s, i + 1, 2), num(s, i + if colon { 4 } else { 3 }, 2)) {
                    (Some(h), Some(m)) => (h, m),
                    _ => return f64::NAN,
                };
                if h > 23 || m > 59 {
                    return f64::NAN;
                }
                offset = sign * (h * 60 + m);
                i += if colon { 6 } else { 5 };
            }
            _ => {}
        }
    }
    if i != s.len() {
        return f64::NAN;
    }
    // V8 accepts any day 1-31 and lets it roll into the next month.
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return f64::NAN;
    }
    if hour > 24 || minute > 59 || second > 59 || (hour == 24 && (minute > 0 || second > 0 || millis > 0.0)) {
        return f64::NAN;
    }
    let days = days_from_civil(year, month, day);
    let ms = ((days * 24 + hour) * 60 + minute - offset) as f64 * 60_000.0 + second as f64 * 1000.0 + millis;
    if ms.abs() > 8.64e15 {
        return f64::NAN;
    }
    ms
}

/// `new Date(ms).toISOString()`; `None` where JavaScript throws
/// `RangeError: Invalid time value`.
pub fn iso_string(ms: f64) -> Option<String> {
    if !ms.is_finite() || ms.abs() > 8.64e15 {
        return None;
    }
    let ms = ms.trunc() as i64;
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else if y < 0 {
        format!("-{:06}", -y)
    } else {
        format!("+{y:06}")
    };
    Some(format!(
        "{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_print_like_javascript() {
        for (f, s) in [
            (50.0, "50"),
            (2.5, "2.5"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1e-7, "1e-7"),
            (0.000001, "0.000001"),
            (-1.5e300, "-1.5e+300"),
            (123.456, "123.456"),
            (-0.0, "0"),
            (12345678901234567890.0, "12345678901234567000"),
        ] {
            assert_eq!(number_string(f), s, "{f}");
        }
    }

    #[test]
    fn normalize_and_stringify_match_json_stringify() {
        let v = normalize(serde_json::from_str(r#"{"b":1.0,"2":"x","a":[2.50,1e21,-0.0],"1":null,"big":12345678901234567890}"#).unwrap());
        assert_eq!(v["b"], json!(1));
        assert_eq!(stringify(&v), r#"{"1":null,"2":"x","b":1,"a":[2.5,1e+21,0],"big":12345678901234567000}"#);
        assert_eq!(stringify(&json!("a\"\n\u{1}é")), "\"a\\\"\\n\\u0001é\"");
    }

    #[test]
    fn strings_entries_and_slices() {
        assert_eq!(string(Some(&json!([1, null, "a", [2, 3]]))), "1,,a,2,3");
        assert_eq!(string(Some(&json!({}))), "[object Object]");
        assert_eq!(string(None), "undefined");
        let keys: Vec<String> = entries(&json!({"z": 1, "10": 2, "2": 3, "01": 4})).into_iter().map(|(k, _)| k).collect();
        assert_eq!(keys, ["2", "10", "z", "01"]);
        assert_eq!(slice_utf16("ab😀c", 3), "ab😀");
        assert_eq!(slice_utf16("abc", 240), "abc");
        assert!(!truthy(Some(&json!(0.0))) && truthy(Some(&json!("0"))) && !truthy(Some(&json!(""))));
    }

    #[test]
    fn dates_trim_and_uri_components() {
        // Values from Node's `Date.parse`.
        assert_eq!(parse_date("2026-11-19T10:20:30Z"), 1_795_083_630_000.0);
        assert_eq!(parse_date("2026-11-19T10:20:30.5+01:00"), 1_795_080_030_500.0);
        assert_eq!(parse_date("2026-11-19"), 1_795_046_400_000.0);
        assert_eq!(parse_date("1970-01"), 0.0);
        assert_eq!(parse_date("2026-02-30"), 1_772_409_600_000.0);
        assert_eq!(parse_date("2026-11-19T10:20:30+0100"), 1_795_080_030_000.0);
        assert_eq!(parse_date("2026-11-19T24:00:00Z"), 1_795_132_800_000.0);
        assert_eq!(parse_date("+002026-11-19"), 1_795_046_400_000.0);
        assert!(parse_date("2026-02-32").is_nan() && parse_date("soon").is_nan() && parse_date("").is_nan());
        assert_eq!(iso_string(1_795_083_630_123.0).unwrap(), "2026-11-19T10:20:30.123Z");
        assert_eq!(iso_string(-1.0).unwrap(), "1969-12-31T23:59:59.999Z");
        assert!(iso_string(f64::NAN).is_none() && iso_string(9e15).is_none());
        assert_eq!(trim("\u{feff} \t tok \u{2028}\n"), "tok");
        assert_eq!(trim("\u{85}x"), "\u{85}x");
        assert_eq!(encode_uri_component("a b/é!~*'()-_.&=?"), "a%20b%2F%C3%A9!~*'()-_.%26%3D%3F");
    }
}
