use super::prompter::ScriptedPrompter;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use verbs_broker::desktop::Paths;
use verbs_broker::prompt::Answer;
use verbs_broker::{Broker, Config};
use zbus::Connection;

pub struct Env {
    pub dir: tempfile::TempDir,
    pub prompter: Arc<ScriptedPrompter>,
    pub deny_cooldown: Duration,
    pub broker: Option<Broker>,
}

impl Env {
    pub fn new(answer: Answer) -> Env {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("data/applications")).unwrap();
        std::fs::create_dir_all(dir.path().join("flatpak/app")).unwrap();
        Env {
            dir,
            prompter: ScriptedPrompter::new(answer),
            deny_cooldown: Duration::ZERO,
            broker: None,
        }
    }

    pub fn paths(&self) -> Paths {
        Paths {
            data_home: self.dir.path().join("data"),
            data_dirs: vec![],
            flatpak_installations: vec![self.dir.path().join("flatpak")],
            proc_root: "/proc".into(),
        }
    }

    pub fn state_dir(&self) -> PathBuf {
        self.dir.path().join("state")
    }

    pub fn add_desktop_file(&self, app_id: &str, name: &str, provider: bool) {
        let implements = if provider {
            "Implements=nz.blair.VerbsProvider1;\n"
        } else {
            ""
        };
        std::fs::write(
            self.dir.path().join("data/applications").join(format!("{app_id}.desktop")),
            format!("[Desktop Entry]\nType=Application\nName={name}\nIcon=icon-{app_id}\nExec=true\n{implements}"),
        )
        .unwrap();
    }

    pub fn remove_desktop_file(&self, app_id: &str) {
        std::fs::remove_file(
            self.dir
                .path()
                .join("data/applications")
                .join(format!("{app_id}.desktop")),
        )
        .unwrap();
    }

    pub fn add_installed_flatpak(&self, app_id: &str) {
        std::fs::create_dir_all(self.dir.path().join("flatpak/app").join(app_id)).unwrap();
    }

    pub fn seed_connection_before_start(
        &self,
        client: &str,
        provider: &str,
        actions: &[(&str, &str)],
    ) {
        let actions: serde_json::Map<String, serde_json::Value> = actions
            .iter()
            .map(|(n, l)| (n.to_string(), (*l).into()))
            .collect();
        let body = serde_json::json!({
            "version": 1,
            "connections": [{
                "client_app_id": client, "client_sandboxed": false,
                "provider_app_id": provider, "actions": actions
            }]
        });
        std::fs::create_dir_all(self.state_dir()).unwrap();
        std::fs::write(
            self.state_dir().join("connections.json"),
            serde_json::to_vec(&body).unwrap(),
        )
        .unwrap();
    }

    pub async fn start(&mut self) {
        let cfg = Config {
            paths: self.paths(),
            state_dir: self.state_dir(),
            prompter: self.prompter.clone(),
            deny_cooldown: self.deny_cooldown,
            desktop_rescan_interval: Duration::from_millis(100),
        };
        let conn = Connection::session().await.unwrap();
        self.broker = Some(Broker::start(conn, cfg).await.expect("broker starts"));
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        if let Some(b) = self.broker.take() {
            tokio::task::block_in_place(|| {
                tokio::runtime::Handle::current().block_on(b.shutdown())
            });
        }
    }
}
