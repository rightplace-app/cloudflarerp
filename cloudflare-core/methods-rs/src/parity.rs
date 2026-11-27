//! Replays the recorded Applet contract, including Core-owned Cloud Servers operations.
use super::*;
use rp_applet_guest::testing;
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

const GOLDEN: &str = include_str!("../tests-data/parity.json");

/// The script key of an operation: its name, or the command / method it
/// carries.
fn key(name: &str, params: &Value) -> String {
    match name {
        "core.invoke" => format!("core.invoke:{}", params["cmd"].as_str().unwrap_or_default()),
        "methods.invoke" => format!("methods.invoke:{}", params["name"].as_str().unwrap_or_default()),
        _ => name.to_owned(),
    }
}

#[test]
fn every_declared_method_is_exported() {
    let manifest: Value = serde_json::from_str(include_str!("../../applet.json")).unwrap();
    let prefix = format!("{APPLET_ID}.");
    let mut declared: Vec<String> =
        manifest["methods"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().trim_start_matches(&prefix).to_owned()).collect();
    let mut exported: Vec<String> = RP_METHOD_VERBS.iter().map(|v| (*v).to_owned()).collect();
    declared.sort();
    exported.sort();
    assert_eq!(declared, exported);
}

#[test]
fn matches_the_typescript_recordings() {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    TEST_NOW.with(|now| now.set(golden["now"].as_f64()));
    let cases = golden["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let verb = case["verb"].as_str().unwrap();
        let handler = RP_METHODS.iter().find(|(v, _)| *v == verb).unwrap_or_else(|| panic!("no method {verb}")).1;
        let mut queues: HashMap<String, VecDeque<Value>> = HashMap::new();
        for (op, replies) in case["replies"].as_object().into_iter().flatten() {
            queues.insert(op.clone(), replies.as_array().unwrap().iter().cloned().collect());
        }
        let mut defaults: HashMap<String, Value> = HashMap::new();
        defaults.insert("eventEmit".into(), Value::Null);
        for (op, reply) in case["defaults"].as_object().into_iter().flatten() {
            defaults.insert(op.clone(), reply.clone());
        }
        let calls: Rc<RefCell<Vec<Value>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |op, params| {
            seen.borrow_mut().push(json!({ "name": op, "params": params }));
            let k = key(op, params);
            let reply = match queues.get_mut(&k).and_then(VecDeque::pop_front) {
                Some(reply) => reply,
                None => defaults.get(&k).cloned().ok_or_else(|| ("unscripted".to_owned(), format!("unscripted {k}")))?,
            };
            match reply.get("$throw").and_then(Value::as_str) {
                Some(message) => Err(("failed".to_owned(), message.to_owned())),
                None => Ok(reply),
            }
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("res-1".into()) };
        let out = handler(&ctx, case["params"].clone());
        assert_eq!(Value::Array(calls.borrow().clone()), case["calls"], "{name}: host calls");
        match (&out, case["error"].as_str()) {
            (Ok(value), None) => assert_eq!(value, &case["result"], "{name}: result"),
            (Err(error), Some(expected)) => {
                assert_eq!(error.message, expected, "{name}: error");
                if let Some(code) = case["code"].as_str() {
                    assert_eq!(error.code.as_deref(), Some(code), "{name}: error code");
                }
            }
            _ => panic!("{name}: rust {out:?} but ts error {:?} result {}", case["error"], case["result"]),
        }
    }
    for verb in RP_METHOD_VERBS {
        assert!(cases.iter().any(|c| c["verb"] == *verb), "no golden case for {verb}");
    }
}
