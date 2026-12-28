//! Whether whole buckets and databases may be deleted through this Applet (owner, 2026-12-28): off
//! until the person turns it on in the Applet's settings. It holds for the pages, agents and other
//! Applets alike, so the methods ask here and not only the page.

use crate::cf::{get_resource_config, set_config, T};
use rp_applet_guest::Ctx;
use serde_json::json;

const KEY: &str = "allowStorageDeletion";

pub const OFF: &str = "Deleting buckets and databases is off for this Applet. The person can turn it on in this Applet's settings, under Deletion.";
pub const BY_ITS_METHOD: &str = "Buckets, databases, KV namespaces and Hyperdrive configs are deleted with the methods of cloudflare-storage only, which ask for the name.";

/// Settings that cannot be read allow nothing.
pub fn allowed(ctx: &Ctx, resource_id: &str) -> bool {
    get_resource_config(ctx, resource_id).is_ok_and(|config| config[KEY] == json!(true))
}

pub fn set(ctx: &Ctx, resource_id: &str, allowed: bool) -> T<()> {
    set_config(ctx, resource_id, json!({ KEY: allowed }))
}

/// Whether the path names a whole bucket, database, namespace or Hyperdrive config.
pub fn whole_thing(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or_default();
    let parts: Vec<String> = path.split('/').map(plain).filter(|part| !part.is_empty()).collect();
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    let ["accounts", _, rest @ ..] = parts.as_slice() else { return false };
    matches!(rest, ["r2", "buckets", _] | ["d1", "database", _] | ["storage", "kv", "namespaces", _] | ["hyperdrive", "configs", _])
}

/// `%72%32` is `r2` at Cloudflare too.
fn plain(part: &str) -> String {
    let bytes = part.as_bytes();
    let (mut out, mut at) = (Vec::with_capacity(bytes.len()), 0);
    while at < bytes.len() {
        let code = (bytes[at] == b'%').then(|| part.get(at + 1..at + 3)).flatten().and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).trim().to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;

    #[test]
    fn a_path_to_the_whole_thing_is_known_however_it_is_written() {
        for path in ["accounts/a/r2/buckets/site", "accounts/a/R2/buckets/site/", "accounts/a//r2/buckets/site?x=1", "accounts/a/%72%32/buckets/site", "accounts/a/d1/database/1", "accounts/a/storage/kv/namespaces/1", "accounts/a/hyperdrive/configs/1"] {
            assert!(whole_thing(path), "{path}");
        }
        for path in ["accounts/a/r2/buckets", "accounts/a/r2/buckets/site/objects/a.jpg", "accounts/a/storage/kv/namespaces/1/values/k", "zones/z1/dns_records/r1", "%zz"] {
            assert!(!whole_thing(path), "{path}");
        }
    }

    #[test]
    fn it_is_off_until_turned_on_and_when_nobody_can_tell() {
        let ctx = Ctx { applet_id: crate::APPLET_ID.into(), resource_id: Some("C1".into()) };
        for (config, expected) in [(json!({}), false), (json!({ KEY: "true" }), false), (json!({ KEY: false }), false), (json!({ KEY: true }), true)] {
            set_op_handler(move |_, _| Ok(config.clone()));
            assert_eq!(allowed(&ctx, "C1"), expected);
        }
        set_op_handler(|_, _| Err(("op_failed".into(), "no".into())));
        assert!(!allowed(&ctx, "C1"));
    }
}
