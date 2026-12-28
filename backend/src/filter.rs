//! What a dashboard or one of its metrics is about: only these websites, Workers, buckets or databases,
//! and of a website only some addresses, paths, countries, answers or devices.

use serde_json::{json, Value};

const MOST_VALUES: usize = 50;
const LONGEST: usize = 300;
/// The fields, as `filter` names them.
pub const FIELDS: &[&str] = &["websites", "hosts", "paths", "countries", "statuses", "devices", "workers", "buckets", "databases"];

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Filter {
    /// Names of websites, such as `example.com`.
    pub websites: Vec<String>,
    pub hosts: Vec<String>,
    /// What a path begins with.
    pub paths: Vec<String>,
    pub countries: Vec<String>,
    /// `404`, or `5xx` for a hundred of them.
    pub statuses: Vec<String>,
    pub devices: Vec<String>,
    pub workers: Vec<String>,
    pub buckets: Vec<String>,
    pub databases: Vec<String>,
}

fn status(text: &str) -> Option<(u32, u32)> {
    if let Some(class) = text.strip_suffix("xx").and_then(|class| class.parse::<u32>().ok()).filter(|class| (1..=5).contains(class)) {
        return Some((class * 100, class * 100 + 100));
    }
    text.parse::<u32>().ok().filter(|code| text.len() == 3 && (100..600).contains(code)).map(|code| (code, code + 1))
}

impl Filter {
    /// Nothing given is no filter. What it does not know is an error: a filter that is not applied would show wrong numbers.
    pub fn read(value: &Value) -> Result<Self, String> {
        if value.is_null() {
            return Ok(Self::default());
        }
        let given = value.as_object().ok_or("filter is an object")?;
        let mut out = Self::default();
        for (key, values) in given {
            let values = values.as_array().ok_or_else(|| format!("filter.{key} is a list of texts"))?;
            if values.len() > MOST_VALUES {
                return Err(format!("filter.{key} takes {MOST_VALUES} values at most"));
            }
            let mut texts = Vec::new();
            for one in values {
                let text = one.as_str().map(str::trim).filter(|text| !text.is_empty() && text.chars().count() <= LONGEST && !text.chars().any(char::is_control)).ok_or_else(|| format!("filter.{key} is a list of texts"))?;
                texts.push(match key.as_str() {
                    "countries" if text.len() == 2 && text.bytes().all(|b| b.is_ascii_alphabetic()) => text.to_ascii_uppercase(),
                    "countries" => return Err("filter.countries takes two-letter codes, such as CA".into()),
                    "websites" | "hosts" => text.to_ascii_lowercase(),
                    "paths" if text.starts_with('/') && !text.contains('%') => text.to_owned(),
                    "paths" => return Err("filter.paths takes what a path begins with, such as /blog, without %".into()),
                    "statuses" => { let text = text.to_ascii_lowercase(); status(&text).ok_or("filter.statuses takes 404 or 5xx")?; text }
                    "devices" => { let text = text.to_ascii_lowercase(); if !matches!(text.as_str(), "desktop" | "mobile" | "tablet") { return Err("filter.devices takes desktop, mobile and tablet".into()); } text }
                    _ => text.to_owned(),
                });
            }
            *match key.as_str() {
                "websites" => &mut out.websites,
                "hosts" => &mut out.hosts,
                "paths" => &mut out.paths,
                "countries" => &mut out.countries,
                "statuses" => &mut out.statuses,
                "devices" => &mut out.devices,
                "workers" => &mut out.workers,
                "buckets" => &mut out.buckets,
                "databases" => &mut out.databases,
                _ => return Err(format!("filter has no {key}. It takes {}.", FIELDS.join(", "))),
            } = texts;
        }
        Ok(out)
    }

    /// Only the fields that are set.
    pub fn to_json(&self) -> Value {
        let all = [&self.websites, &self.hosts, &self.paths, &self.countries, &self.statuses, &self.devices, &self.workers, &self.buckets, &self.databases];
        Value::Object(FIELDS.iter().zip(all).filter(|(_, values)| !values.is_empty()).map(|(key, values)| ((*key).to_owned(), json!(values))).collect())
    }

    /// Whether it asks for what only Cloudflare's detailed numbers of websites tell apart.
    pub fn is_detailed(&self) -> bool {
        !(self.hosts.is_empty() && self.paths.is_empty() && self.devices.is_empty())
    }

    /// The conditions for requests to websites, each after a comma. `more` is one of its own.
    pub fn requests(&self, zones: &[String], more: Option<&str>) -> String {
        let mut out = String::new();
        for (field, values) in [("zoneTag", zones), ("clientRequestHTTPHost", &self.hosts), ("clientCountryName", &self.countries), ("clientDeviceType", &self.devices)] {
            out.push_str(&any_of(field, values));
        }
        let mut all: Vec<String> = Vec::new();
        if !self.paths.is_empty() {
            all.push(format!("{{OR:[{}]}}", self.paths.iter().map(|path| format!("{{clientRequestPath_like:{}}}", json!(format!("{path}%")))).collect::<Vec<_>>().join(",")));
        }
        if !self.statuses.is_empty() {
            all.push(format!("{{OR:[{}]}}", self.statuses.iter().filter_map(|text| status(text)).map(|(from, to)| format!("{{edgeResponseStatus_geq:{from},edgeResponseStatus_lt:{to}}}")).collect::<Vec<_>>().join(",")));
        }
        all.extend(more.map(|one| format!("{{{one}}}")));
        if !all.is_empty() {
            out.push_str(&format!(",AND:[{}]", all.join(",")));
        }
        out
    }
}

/// `,scriptName_in:["a","b"]`, and nothing for no value.
pub fn any_of(field: &str, values: &[String]) -> String {
    if values.is_empty() { String::new() } else { format!(",{field}_in:{}", json!(values)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_filter_is_read_strictly_and_written_as_conditions() {
        let filter = Filter::read(&json!({ "hosts": ["WWW.Shop.test"], "paths": ["/blog", "/a\"b"], "countries": ["ca"], "statuses": ["5XX", "404"], "devices": ["mobile"], "workers": [] })).unwrap();
        assert_eq!(filter.to_json(), json!({ "hosts": ["www.shop.test"], "paths": ["/blog", "/a\"b"], "countries": ["CA"], "statuses": ["5xx", "404"], "devices": ["mobile"] }));
        assert!(filter.is_detailed());
        assert_eq!(filter.requests(&["z1".into()], Some("edgeResponseStatus_geq:500")),
            r#",zoneTag_in:["z1"],clientRequestHTTPHost_in:["www.shop.test"],clientCountryName_in:["CA"],clientDeviceType_in:["mobile"],AND:[{OR:[{clientRequestPath_like:"/blog%"},{clientRequestPath_like:"/a\"b%"}]},{OR:[{edgeResponseStatus_geq:500,edgeResponseStatus_lt:600},{edgeResponseStatus_geq:404,edgeResponseStatus_lt:405}]},{edgeResponseStatus_geq:500}]"#);
        assert_eq!(Filter::read(&Value::Null).unwrap().requests(&[], None), "");
        for wrong in [json!({ "site": ["a"] }), json!({ "paths": ["blog"] }), json!({ "paths": ["/a%"] }), json!({ "countries": ["Canada"] }), json!({ "statuses": ["6xx"] }), json!({ "devices": ["tv"] }), json!({ "websites": "a" }), json!({ "websites": [""] }), json!([])] {
            assert!(Filter::read(&wrong).is_err(), "{wrong}");
        }
    }
}
