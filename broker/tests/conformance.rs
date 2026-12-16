use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use verbs_broker::actions::parse_action_list;
use verbs_broker::desktop::{DesktopIndex, Paths};
use verbs_broker::identity::{self, Kind};
use verbs_broker::{json, unit};

fn check_cases(file: &str, failure: impl Fn(&Value) -> Option<String>) {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../interfaces/conformance")
        .join(file);
    let doc: Value = serde_json::from_slice(
        &std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display())),
    )
    .unwrap();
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
        let got: BTreeMap<String, String> = parse_action_list(&text)
            .into_iter()
            .map(|a| (a.name, a.level.as_str().to_string()))
            .collect();
        let want: BTreeMap<String, String> = c["kept"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
            .collect();
        (got != want).then(|| format!("{}: expected {want:?}, got {got:?}", c["name"]))
    });
}

#[test]
fn actions_are_passed_on_unchanged() {
    let text = r#"[ {"name":"a", "inputSchema":{"type":"object"},"x":1.0e2, "_meta":{"k":"é"}} ]"#;
    let a = parse_action_list(text);
    assert_eq!(
        a[0].raw,
        r#"{"name":"a", "inputSchema":{"type":"object"},"x":1.0e2, "_meta":{"k":"é"}}"#
    );
}

#[test]
fn unit_names_json() {
    check_cases("unit-names.json", |c| {
        let (u, want) = (c["unit"].as_str().unwrap(), c["app_id"].as_str().unwrap());
        let got = unit::app_id_from_unit(u);
        (got != want).then(|| format!("{u}: expected {want:?}, got {got:?}"))
    });
}

fn paths_in(d: &Path) -> Paths {
    Paths {
        data_home: d.join("data"),
        data_dirs: vec![],
        flatpak_installations: vec![d.join("flatpak")],
        proc_root: d.join("proc"),
    }
}

fn write(path: PathBuf, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn cgroup(unit: &str) -> String {
    format!("0::/user.slice/user-1000.slice/user@1000.service/app.slice/{unit}\n")
}

#[test]
fn unit_app_id_needs_a_desktop_file_and_is_never_an_installed_flatpak() {
    let d = tempfile::tempdir().unwrap();
    write(
        d.path().join("data/applications/org.example.Mail.desktop"),
        "[Desktop Entry]\nName=Mail\n",
    );
    write(
        d.path().join("data/applications/org.example.Flat.desktop"),
        "[Desktop Entry]\nName=Flat\n",
    );
    std::fs::create_dir_all(d.path().join("flatpak/app/org.example.Flat")).unwrap();
    let paths = paths_in(d.path());
    let index = DesktopIndex::scan(&paths);
    let app_id = |unit| identity::host_app_id(&paths, &index, &cgroup(unit));
    assert_eq!(
        app_id("app-gnome-org.example.Mail-1.scope"),
        "org.example.Mail"
    );
    assert_eq!(app_id("app-gnome-org.example.Other-1.scope"), "");
    assert_eq!(app_id("app-gnome-org.example.Flat-1.scope"), "");
    assert_eq!(app_id("app-flatpak-org.example.Flat-42.scope"), "");
}

#[test]
fn processes_are_identified_as_flatpak_other_sandbox_or_host() {
    let d = tempfile::tempdir().unwrap();
    write(
        d.path().join("data/applications/org.example.Mail.desktop"),
        "[Desktop Entry]\nName=Mail\n",
    );
    let proc_ = d.path().join("proc");
    let mail_unit = cgroup("app-gnome-org.example.Mail-1.scope");
    write(
        proc_.join("10/root/.flatpak-info"),
        "[Application]\nname=org.example.Flat\n[Instance]\nname=nope\n",
    );
    write(proc_.join("10/cgroup"), &mail_unit);
    write(proc_.join("11/cgroup"), &cgroup("snap.foo.foo-1.scope"));
    std::fs::create_dir_all(proc_.join("11/root")).unwrap();
    write(proc_.join("12/cgroup"), &mail_unit);
    std::fs::create_dir_all(proc_.join("12/root")).unwrap();
    write(proc_.join("13/root/.linyaps"), "{}");
    write(proc_.join("13/cgroup"), &mail_unit);
    let paths = paths_in(d.path());
    let index = DesktopIndex::scan(&paths);
    let id = |pid| {
        let i = identity::identify_pid(&paths, &index, pid);
        (i.kind, i.app_id)
    };
    assert_eq!(id(10), (Kind::Flatpak, "org.example.Flat".into()));
    assert_eq!(id(11), (Kind::OtherSandbox, String::new()));
    assert_eq!(id(12), (Kind::Host, "org.example.Mail".into()));
    assert_eq!(id(13), (Kind::OtherSandbox, String::new()));
    assert_eq!(id(99), (Kind::Unknown, String::new()));
}
