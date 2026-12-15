#![allow(dead_code, unused_imports, clippy::type_complexity)]

mod client;
mod env;
mod prompter;
mod provider;

pub use client::*;
pub use env::*;
pub use provider::*;

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

pub const BROKER: &str = "nz.blair.Verbs";
pub const PATH: &str = "/nz/blair/Verbs";
pub const IFACE: &str = "nz.blair.Verbs1";

static BUS_NAME_LOCK: Mutex<()> = Mutex::new(());

pub fn bus_name_lock() -> MutexGuard<'static, ()> {
    BUS_NAME_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub async fn wait_for<F, Fut>(what: &str, mut f: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..100 {
        if f().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

pub const MAIL_ACTIONS: &str = r#"[
  {"name":"search","title":"Search messages","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"archive","inputSchema":{"type":"object"},"confirmation":"prompt"},
  {"name":"send","title":"Send email","description":"Sends it.","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"n":{"type":"number"}}}},
  {"name":"slow","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"fail","inputSchema":{"type":"object"},"confirmation":"none"},
  {"name":"bad"},
  "junk"
]"#;
