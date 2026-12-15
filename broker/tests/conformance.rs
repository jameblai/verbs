use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use verbs_broker::actions::parse_action_list;
use verbs_broker::desktop::{DesktopIndex, Paths};
use verbs_broker::{identity, json, unit};

fn check_cases(file: &str, failure: impl Fn(&Value) -> Option<String>) {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/conformance").join(file);
    let doc: Value = serde_json::from_slice(&std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    let failures: Vec<String> = cases.iter().filter_map(failure).collect();
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn arguments_json() {
    check_cases("arguments.json", |c| {
        let ok = c["ok"].as_bool().unwrap();
        let got = json::check_arguments(c["arguments"].as_str().unwrap());
        (got.is_ok() != ok).then(|| format!("{}: expected ok={ok}, got {got:?}", c["name"]))
    });
}

#[test]
fn actions_json() {
    check_cases("actions.json", |c| {
        let text = serde_json::to_string(&c["actions"]).unwrap();
        let got: BTreeMap<String, String> =
            parse_action_list(&text).into_iter().map(|a| (a.name, a.level.as_str().to_string())).collect();
        let want: BTreeMap<String, String> =
            c["kept"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
        (got != want).then(|| format!("{}: expected {want:?}, got {got:?}", c["name"]))
    });
}

#[test]
fn actions_are_passed_on_unchanged() {
    let text = r#"[ {"name":"a", "inputSchema":{"type":"object"},"x":1.0e2, "_meta":{"k":"é"}} ]"#;
    let a = parse_action_list(text);
    assert_eq!(a[0].raw, r#"{"name":"a", "inputSchema":{"type":"object"},"x":1.0e2, "_meta":{"k":"é"}}"#);
}

#[test]
fn unit_names_json() {
    check_cases("unit-names.json", |c| {
        let (u, want) = (c["unit"].as_str().unwrap(), c["app_id"].as_str().unwrap());
        let got = unit::app_id_from_unit(u);
        (got != want).then(|| format!("{u}: expected {want:?}, got {got:?}"))
    });
}

#[test]
fn unit_app_id_needs_desktop_file_and_not_flatpak() {
    let d = tempfile::tempdir().unwrap();
    let apps = d.path().join("data/applications");
    std::fs::create_dir_all(&apps).unwrap();
    std::fs::write(apps.join("org.example.Mail.desktop"), "[Desktop Entry]\nName=Mail\n").unwrap();
    std::fs::write(apps.join("org.example.Flat.desktop"), "[Desktop Entry]\nName=Flat\n").unwrap();
    std::fs::create_dir_all(d.path().join("flatpak/app/org.example.Flat")).unwrap();
    let paths = Paths {
        data_home: d.path().join("data"),
        data_dirs: vec![],
        flatpak_installations: vec![d.path().join("flatpak")],
        proc_root: d.path().join("proc"),
    };
    let index = DesktopIndex::scan(&paths);
    let cg = |unit: &str| format!("0::/user.slice/user-1000.slice/user@1000.service/app.slice/{unit}\n");
    assert_eq!(identity::host_app_id(&paths, &index, &cg("app-gnome-org.example.Mail-1.scope")), "org.example.Mail");
    assert_eq!(identity::host_app_id(&paths, &index, &cg("app-gnome-org.example.Other-1.scope")), "");
    assert_eq!(identity::host_app_id(&paths, &index, &cg("app-flatpak-org.example.Flat-42.scope")), "");

    let proc_ = d.path().join("proc");
    std::fs::create_dir_all(proc_.join("10/root")).unwrap();
    std::fs::write(proc_.join("10/root/.flatpak-info"), "[Application]\nname=org.example.Flat\n").unwrap();
    std::fs::write(proc_.join("10/cgroup"), cg("app-flatpak-org.example.Flat-42.scope")).unwrap();
    std::fs::create_dir_all(proc_.join("11/root")).unwrap();
    std::fs::write(proc_.join("11/cgroup"), cg("snap.foo.foo-1.scope")).unwrap();
    std::fs::create_dir_all(proc_.join("12/root")).unwrap();
    std::fs::write(proc_.join("12/cgroup"), cg("app-gnome-org.example.Mail-1.scope")).unwrap();
    std::fs::create_dir_all(proc_.join("13/root")).unwrap();
    std::fs::write(proc_.join("13/root/.linyaps"), "{}").unwrap();
    std::fs::write(proc_.join("13/cgroup"), cg("app-gnome-org.example.Mail-1.scope")).unwrap();

    let id = identity::identify_pid(&paths, &index, 10);
    assert_eq!((id.kind, id.app_id.as_str()), (identity::Kind::Flatpak, "org.example.Flat"));
    let id = identity::identify_pid(&paths, &index, 11);
    assert_eq!((id.kind, id.app_id.as_str()), (identity::Kind::OtherSandbox, ""));
    let id = identity::identify_pid(&paths, &index, 12);
    assert_eq!((id.kind, id.app_id.as_str()), (identity::Kind::Host, "org.example.Mail"));
    let id = identity::identify_pid(&paths, &index, 13);
    assert_eq!((id.kind, id.app_id.as_str()), (identity::Kind::OtherSandbox, ""));
    let id = identity::identify_pid(&paths, &index, 99);
    assert_eq!(id.kind, identity::Kind::Unknown);
}
