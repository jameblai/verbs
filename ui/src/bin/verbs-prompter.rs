use gtk::glib;
use std::io::BufRead;
use std::process::ExitCode;
use verbs_ui_protocol::PromptRequest;

fn exit_when_stdin_closes() {
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        std::process::exit(1);
    });
}

fn main() -> ExitCode {
    glib::set_prgname(Some("nz.blair.VerbsPrompter"));
    let mut line = String::new();
    let _ = std::io::stdin().lock().read_line(&mut line);
    let Ok(request) = serde_json::from_str::<PromptRequest>(&line) else {
        eprintln!("verbs-prompter: expected a prompt as one JSON line on stdin");
        return ExitCode::from(2);
    };
    exit_when_stdin_closes();
    if gtk::init().is_err() {
        eprintln!("verbs-prompter: cannot open a display");
        return ExitCode::FAILURE;
    }
    verbs_ui::show_prompt(request);
    glib::MainLoop::new(None, false).run();
    ExitCode::FAILURE
}
