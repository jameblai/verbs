use std::path::PathBuf;
use verbs_ui_protocol::{PromptRequest, SettingsUpdate};

fn kind(request: &PromptRequest) -> &'static str {
    match request {
        PromptRequest::Chooser(_) => "chooser",
        PromptRequest::Connection(_) => "connection",
        PromptRequest::Call(_) => "call",
        PromptRequest::NotRunning(_) => "not-running",
    }
}

#[test]
fn every_fixture_is_one_line_the_windows_read() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let mut read = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.trim_end().lines().count(), 1, "{name}");
        if name.starts_with("settings-") {
            serde_json::from_str::<SettingsUpdate>(&text).unwrap_or_else(|e| panic!("{name}: {e}"));
        } else {
            let request = serde_json::from_str::<PromptRequest>(&text)
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            assert!(name.starts_with(&format!("{}-", kind(&request))), "{name}");
        }
        read += 1;
    }
    assert!(read > 0);
}
