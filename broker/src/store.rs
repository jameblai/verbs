use crate::actions::{Action, Level};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ClientKey {
    pub app_id: String,
    pub sandboxed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredConnection {
    pub client_app_id: String,
    pub client_sandboxed: bool,
    pub provider_app_id: String,
    pub actions: BTreeMap<String, Level>,
}

impl StoredConnection {
    pub fn client(&self) -> ClientKey {
        ClientKey { app_id: self.client_app_id.clone(), sandboxed: self.client_sandboxed }
    }

    fn is(&self, client: &ClientKey, provider: &str) -> bool {
        self.client_app_id == client.app_id && self.client_sandboxed == client.sandboxed && self.provider_app_id == provider
    }

    pub fn visible<'a>(&self, current: &'a [Action]) -> Vec<&'a Action> {
        current
            .iter()
            .filter(|a| self.actions.get(&a.name).is_some_and(|&approved| a.level >= approved))
            .collect()
    }

    pub fn pending<'a>(&self, current: &'a [Action]) -> Vec<&'a Action> {
        current.iter().filter(|a| self.actions.get(&a.name).is_none_or(|&approved| a.level < approved)).collect()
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
                    eprintln!("verbs-broker: {} is unreadable ({e}); moving it aside", path.display());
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
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_vec_pretty(&FileFormat { version: 1, connections: self.connections.clone() })?;
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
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

    #[test]
    fn visibility_rules() {
        let v1 = parse_action_list(r#"[{"name":"a","inputSchema":{"type":"object"},"confirmation":"always"},{"name":"b","inputSchema":{"type":"object"},"confirmation":"none"}]"#);
        let mut c = StoredConnection {
            client_app_id: "c.c".into(),
            client_sandboxed: false,
            provider_app_id: "p.p".into(),
            actions: BTreeMap::new(),
        };
        c.approve(&v1);
        assert_eq!(c.visible(&v1).len(), 2);
        assert!(c.pending(&v1).is_empty());
        let v2 = parse_action_list(r#"[{"name":"a","inputSchema":{"type":"object"},"confirmation":"none"},{"name":"b","inputSchema":{"type":"object"}},{"name":"n","inputSchema":{"type":"object"}}]"#);
        let names: Vec<_> = c.visible(&v2).iter().map(|a| a.name.clone()).collect();
        assert_eq!(names, vec!["b"]);
        assert!(!c.pending(&v2).is_empty());
        c.approve(&parse_action_list("[]"));
        assert_eq!(c.actions.len(), 2);
    }

    #[test]
    fn save_and_load() {
        let d = tempfile::tempdir().unwrap();
        let mut s = Store::load(&d.path().join("verbs"));
        s.connections.push(StoredConnection {
            client_app_id: "c.c".into(),
            client_sandboxed: true,
            provider_app_id: "p.p".into(),
            actions: [("a".to_string(), Level::Prompt)].into(),
        });
        s.save().unwrap();
        let s2 = Store::load(&d.path().join("verbs"));
        assert_eq!(s2.connections, s.connections);
    }
}
