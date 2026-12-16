use crate::actions::{Action, Level};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ClientKey {
    #[serde(rename = "client_app_id")]
    pub app_id: String,
    #[serde(rename = "client_sandboxed")]
    pub sandboxed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredConnection {
    #[serde(flatten)]
    pub client: ClientKey,
    pub provider_app_id: String,
    pub actions: BTreeMap<String, Level>,
}

impl StoredConnection {
    fn is(&self, client: &ClientKey, provider: &str) -> bool {
        &self.client == client && self.provider_app_id == provider
    }

    pub fn usable<'a>(&self, current: &'a [Action]) -> Vec<&'a Action> {
        current
            .iter()
            .filter(|a| {
                self.actions
                    .get(&a.name)
                    .is_some_and(|&approved| a.level >= approved)
            })
            .collect()
    }

    pub fn pending<'a>(&self, current: &'a [Action]) -> Vec<&'a Action> {
        current
            .iter()
            .filter(|a| {
                self.actions
                    .get(&a.name)
                    .is_none_or(|&approved| a.level < approved)
            })
            .collect()
    }

    pub fn approve(&mut self, shown: &[Action]) {
        for a in shown {
            self.actions.insert(a.name.clone(), a.level);
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct FileFormat {
    version: u32,
    connections: Vec<StoredConnection>,
}

#[derive(Debug)]
pub struct Store {
    path: PathBuf,
    pub connections: Vec<StoredConnection>,
}

impl Store {
    pub fn load(state_dir: &Path) -> Store {
        let path = state_dir.join("connections.json");
        let connections = match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<FileFormat>(&bytes) {
                Ok(f) => f.connections,
                Err(e) => {
                    eprintln!(
                        "verbs-broker: {} is unreadable ({e}); moving it aside",
                        path.display()
                    );
                    let _ = std::fs::rename(&path, path.with_extension("json.bad"));
                    Vec::new()
                }
            },
            Err(_) => Vec::new(),
        };
        Store { path, connections }
    }

    pub fn save(&self) -> std::io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        let dir = self.path.parent().unwrap();
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_vec_pretty(&FileFormat {
            version: 1,
            connections: self.connections.clone(),
        })?;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        f.write_all(&body)?;
        f.sync_all()?;
        std::fs::rename(&tmp, &self.path)
    }

    pub fn save_or_log(&self) {
        if let Err(e) = self.save() {
            eprintln!("verbs-broker: cannot save connections: {e}");
        }
    }

    pub fn get(&self, client: &ClientKey, provider: &str) -> Option<&StoredConnection> {
        self.connections.iter().find(|c| c.is(client, provider))
    }

    pub fn get_mut(&mut self, client: &ClientKey, provider: &str) -> Option<&mut StoredConnection> {
        self.connections.iter_mut().find(|c| c.is(client, provider))
    }

    pub fn remove(&mut self, client: &ClientKey, provider: &str) -> bool {
        let before = self.connections.len();
        self.connections.retain(|c| !c.is(client, provider));
        before != self.connections.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::parse_action_list;

    fn actions(levels: &[(&str, &str)]) -> Vec<Action> {
        let defs: Vec<String> = levels
            .iter()
            .map(|(n, l)| {
                format!(
                    r#"{{"name":"{n}","inputSchema":{{"type":"object"}},"confirmation":"{l}"}}"#
                )
            })
            .collect();
        parse_action_list(&format!("[{}]", defs.join(",")))
    }

    fn approved(levels: &[(&str, &str)]) -> StoredConnection {
        let mut c = StoredConnection {
            client: ClientKey {
                app_id: "c.c".into(),
                sandboxed: false,
            },
            provider_app_id: "p.p".into(),
            actions: BTreeMap::new(),
        };
        c.approve(&actions(levels));
        c
    }

    fn names(v: Vec<&Action>) -> Vec<&str> {
        v.into_iter().map(|a| a.name.as_str()).collect()
    }

    #[test]
    fn new_actions_wait_for_approval() {
        let c = approved(&[("a", "none")]);
        let now = actions(&[("a", "none"), ("b", "always")]);
        assert_eq!(names(c.usable(&now)), ["a"]);
        assert_eq!(names(c.pending(&now)), ["b"]);
    }

    #[test]
    fn less_strict_levels_wait_for_approval_and_stricter_ones_apply_at_once() {
        let c = approved(&[("loosened", "always"), ("tightened", "none")]);
        let now = actions(&[("loosened", "prompt"), ("tightened", "always")]);
        assert_eq!(names(c.usable(&now)), ["tightened"]);
        assert_eq!(names(c.pending(&now)), ["loosened"]);
    }

    #[test]
    fn approvals_outlive_absent_actions() {
        let c = approved(&[("a", "prompt")]);
        assert!(c.pending(&[]).is_empty());
        for level in ["prompt", "always"] {
            let back = actions(&[("a", level)]);
            assert_eq!(names(c.usable(&back)), ["a"]);
            assert!(c.pending(&back).is_empty());
        }
    }

    #[test]
    fn connection_applies_only_to_clients_sandboxed_the_same_way() {
        let d = tempfile::tempdir().unwrap();
        let mut s = Store::load(d.path());
        s.connections.push(approved(&[]));
        assert!(
            s.get(
                &ClientKey {
                    app_id: "c.c".into(),
                    sandboxed: false
                },
                "p.p"
            )
            .is_some()
        );
        assert!(
            s.get(
                &ClientKey {
                    app_id: "c.c".into(),
                    sandboxed: true
                },
                "p.p"
            )
            .is_none()
        );
    }

    #[test]
    fn saved_connections_load_back_and_are_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("verbs");
        let mut s = Store::load(&dir);
        s.connections.push(approved(&[("a", "prompt")]));
        s.save().unwrap();
        assert_eq!(Store::load(&dir).connections, s.connections);
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            (mode(&dir), mode(&dir.join("connections.json"))),
            (0o700, 0o600)
        );
    }

    #[test]
    fn store_files_written_before_still_load() {
        let d = tempfile::tempdir().unwrap();
        let written = r#"{
  "version": 1,
  "connections": [
    {
      "client_app_id": "c.c",
      "client_sandboxed": true,
      "provider_app_id": "p.p",
      "actions": {
        "a": "prompt"
      }
    }
  ]
}"#;
        std::fs::write(d.path().join("connections.json"), written).unwrap();
        let s = Store::load(d.path());
        let key = ClientKey {
            app_id: "c.c".into(),
            sandboxed: true,
        };
        assert_eq!(s.get(&key, "p.p").unwrap().actions["a"], Level::Prompt);
        s.save().unwrap();
        assert_eq!(
            std::fs::read_to_string(d.path().join("connections.json")).unwrap(),
            written
        );
    }

    #[test]
    fn unreadable_store_is_moved_aside() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("connections.json"), "{").unwrap();
        assert!(Store::load(d.path()).connections.is_empty());
        assert!(d.path().join("connections.json.bad").exists());
    }
}
