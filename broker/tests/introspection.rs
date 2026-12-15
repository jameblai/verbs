//! Checks that the exported interface matches spec/dbus/nz.blair.Verbs1.xml.
//! Run under `dbus-run-session -- cargo test`.
#![allow(clippy::await_holding_lock)] // serial() is held for the whole test.

mod common;

use common::*;
use std::collections::BTreeMap;
use std::path::PathBuf;
use verbs_broker::prompt::Answer;

/// Everything about an interface that clients depend on.
#[derive(Debug, PartialEq, Default)]
struct Shape {
    /// name -> [(arg name, type, direction)]
    methods: BTreeMap<String, Vec<(String, String, String)>>,
    signals: BTreeMap<String, Vec<(String, String)>>,
    /// name -> (type, access)
    properties: BTreeMap<String, (String, String)>,
}

fn shape(xml: &str, iface: &str) -> Shape {
    let node = zbus_xml::Node::from_reader(xml.as_bytes()).expect("valid introspection XML");
    let i = node
        .interfaces()
        .iter()
        .find(|i| i.name() == iface)
        .unwrap_or_else(|| panic!("{iface} not in XML"));
    let mut s = Shape::default();
    for m in i.methods() {
        let args = m
            .args()
            .iter()
            .map(|a| {
                let dir = match a.direction() {
                    Some(zbus_xml::ArgDirection::Out) => "out",
                    _ => "in",
                };
                (a.name().unwrap_or("").to_string(), a.ty().to_string(), dir.to_string())
            })
            .collect();
        s.methods.insert(m.name().to_string(), args);
    }
    for sig in i.signals() {
        let args = sig.args().iter().map(|a| (a.name().unwrap_or("").to_string(), a.ty().to_string())).collect();
        s.signals.insert(sig.name().to_string(), args);
    }
    for p in i.properties() {
        let access = match p.access() {
            zbus_xml::PropertyAccess::Read => "read",
            zbus_xml::PropertyAccess::Write => "write",
            zbus_xml::PropertyAccess::ReadWrite => "readwrite",
        };
        s.properties.insert(p.name().to_string(), (p.ty().to_string(), access.to_string()));
    }
    s
}

#[tokio::test(flavor = "multi_thread")]
async fn exported_interface_matches_spec() {
    let _g = serial();
    let mut env = Env::new(Answer::Deny);
    env.start().await;

    let spec_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/dbus/nz.blair.Verbs1.xml");
    let spec_xml = std::fs::read_to_string(spec_path).unwrap();
    let want = shape(&spec_xml, IFACE);
    assert_eq!(want.methods.len(), 8);
    assert_eq!(want.signals.len(), 3);
    assert_eq!(want.properties.len(), 1);

    // Introspection is exempt from the app ID rule: no SetName needed.
    let c = Client::new().await;
    let reply = c
        .conn
        .call_method(Some(BROKER), PATH, Some("org.freedesktop.DBus.Introspectable"), "Introspect", &())
        .await
        .unwrap();
    let got_xml: String = reply.body().deserialize().unwrap();
    let got = shape(&got_xml, IFACE);
    assert_eq!(got, want);

    // The standard interfaces are there too.
    for std_iface in ["org.freedesktop.DBus.Properties", "org.freedesktop.DBus.Introspectable", "org.freedesktop.DBus.Peer"] {
        assert!(got_xml.contains(std_iface), "{std_iface} missing");
    }
    env.stop().await;
}
