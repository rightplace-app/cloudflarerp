//! `@rightplace/cloudflare-tunnels` methods in Rust (profile
//! `portable-wasm-v1`, desktop-design.md §21): tunnel inventory (cached),
//! live connectors and ingress configuration.
//!
//! A port of `../src/methods/index.ts` over the Cloudflare helper of
//! `shared/cloudflare/lib/api.ts` (see `cf.rs`). Host access is
//! `http.requestAuthed`, `core.invoke` of `cmd_get_resource` (the
//! account id of the resource config) and `eventEmit`, with the params the
//! Node sidecar sent through `host-ctx.ts`.

mod address;
mod cf;

use address::{check_tunnel_address, save_tunnel_address};
use cf::{acct_path, cf_api, cf_api_all, log_activity, str_param, Req, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

pub(crate) const APPLET_ID: &str = "@rightplace/cloudflare-tunnels";

rp_applet_guest::methods! {
    health => health,
    syncTunnels => sync_tunnels,
    listTunnels => list_tunnels,
    getTunnel => get_tunnel,
    createTunnel => create_tunnel,
    deleteTunnel => delete_tunnel,
    getTunnelConfig => get_tunnel_config,
    updateTunnelConfig => update_tunnel_config,
    saveTunnelAddress => save_tunnel_address,
    checkTunnelAddress => check_tunnel_address,
}

fn do_sync_tunnels(ctx: &Ctx, resource_id: &str) -> Result<usize, MethodError> {
    let path = acct_path(ctx, resource_id, "cfd_tunnel")?;
    let tunnels = cf_api_all(ctx, resource_id, &Req::get(path).query("is_deleted", false))?;
    Ok(tunnels.len())
}

fn health(_ctx: &Ctx, _params: Value) -> R {
    Ok(json!({ "ok": true, "appletId": APPLET_ID, "pid": 0 }))
}

fn sync_tunnels(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    Ok(json!({ "count": do_sync_tunnels(ctx, &resource_id)? }))
}

fn list_tunnels(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let path = acct_path(ctx, &resource_id, "cfd_tunnel")?;
    Ok(Value::Array(cf_api_all(ctx, &resource_id, &Req::get(path).query("is_deleted", false))?))
}

fn get_tunnel(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let tunnel_id = str_param(&params, "tunnelId")?;
    let base = acct_path(ctx, &resource_id, &format!("cfd_tunnel/{tunnel_id}"))?;
    let tunnel = cf_api(ctx, &resource_id, &Req::get(base.clone()))?;
    // Never-run tunnels 404 on connections: show none.
    let connections = match cf_api(ctx, &resource_id, &Req::get(format!("{base}/connections"))) {
        Ok(Value::Null) | Err(_) => json!([]),
        Ok(connections) => connections,
    };
    // `{ ...tunnel, connections }`.
    let mut out = match tunnel {
        Value::Object(entries) => entries,
        _ => serde_json::Map::new(),
    };
    out.insert("connections".into(), connections);
    Ok(Value::Object(out))
}

fn create_tunnel(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let name = str_param(&params, "name")?;
    let path = acct_path(ctx, &resource_id, "cfd_tunnel")?;
    let mut out = cf_api(
        ctx,
        &resource_id,
        &Req::new("POST", path).body(json!({ "name": name, "config_src": "cloudflare" })),
    )?;
    // Whoever has these can answer in the tunnel's place. They stay at Cloudflare, where the person copies them.
    if let Some(fields) = out.as_object_mut() {
        fields.remove("token");
        fields.remove("credentials_file");
    }
    log_activity(ctx, &resource_id, &format!("Created tunnel {name}"));
    Ok(out)
}

fn delete_tunnel(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let tunnel_id = str_param(&params, "tunnelId")?;
    let path = acct_path(ctx, &resource_id, &format!("cfd_tunnel/{tunnel_id}"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("DELETE", path))?;
    log_activity(ctx, &resource_id, "Deleted tunnel");
    Ok(out)
}

fn get_tunnel_config(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let tunnel_id = str_param(&params, "tunnelId")?;
    let path = acct_path(ctx, &resource_id, &format!("cfd_tunnel/{tunnel_id}/configurations"))?;
    cf_api(ctx, &resource_id, &Req::get(path))
}

fn update_tunnel_config(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?;
    let tunnel_id = str_param(&params, "tunnelId")?;
    let config = params.get("config").cloned().unwrap_or(Value::Null);
    if let Some(Value::Array(ingress)) = config.get("ingress") {
        // The last rule must be `{ service }` with no hostname.
        let catch_all = ingress
            .last()
            .and_then(Value::as_object)
            .is_some_and(|last| !last.contains_key("hostname") && last.get("service").is_some_and(Value::is_string));
        if !catch_all {
            return Err(MethodError::new(
                "updateTunnelConfig: ingress must end with a catch-all rule ({ service } with no hostname)",
            ));
        }
    }
    let path = acct_path(ctx, &resource_id, &format!("cfd_tunnel/{tunnel_id}/configurations"))?;
    let out = cf_api(ctx, &resource_id, &Req::new("PUT", path).body(json!({ "config": config })))?;
    log_activity(ctx, &resource_id, "Updated tunnel configuration");
    Ok(out)
}

