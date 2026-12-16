use gtk::glib;
use std::process::ExitCode;
use verbs_ui_protocol::SettingsUpdate;

fn main() -> ExitCode {
    glib::set_prgname(Some("nz.blair.VerbsSettings"));
    if gtk::init().is_err() {
        eprintln!("verbs-settings: cannot open a display");
        return ExitCode::FAILURE;
    }
    let (tx, rx) = async_channel::unbounded();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            match serde_json::from_str::<SettingsUpdate>(&line) {
                Ok(update) => {
                    if tx.send_blocking(update).is_err() {
                        break;
                    }
                }
                Err(e) => eprintln!("verbs-settings: ignoring an unreadable update: {e}"),
            }
        }
        std::process::exit(0);
    });
    verbs_ui::show_settings(rx);
    glib::MainLoop::new(None, false).run();
    ExitCode::FAILURE
}
