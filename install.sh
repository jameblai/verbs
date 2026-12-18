#!/bin/sh
# Builds the Verbs broker and installs it in your user session.
#
#   ./install.sh              build and install, or upgrade an existing install
#   ./install.sh --uninstall  remove the installed files
set -eu

prefix="$HOME/.local"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"

broker_bin="$prefix/bin/verbs-broker"
helper_dir="$prefix/libexec/verbs"
settings_desktop="$data_home/applications/nz.blair.VerbsSettings.desktop"
systemd_unit="$config_home/systemd/user/verbs-broker.service"
dbus_service="$data_home/dbus-1/services/nz.blair.Verbs.service"

repo="$(cd "$(dirname "$0")" && pwd)"

fail() {
  echo "install.sh: $1" >&2
  exit 1
}

reload_session() {
  systemctl --user daemon-reload
  busctl --user call org.freedesktop.DBus /org/freedesktop/DBus \
    org.freedesktop.DBus ReloadConfig
}

uninstall() {
  systemctl --user stop verbs-broker.service 2>/dev/null || true
  rm -f "$broker_bin" "$helper_dir/verbs-prompter" "$helper_dir/verbs-settings" \
    "$settings_desktop" "$systemd_unit" "$dbus_service"
  rmdir "$helper_dir" 2>/dev/null || true
  reload_session
  echo "Removed Verbs. Your saved connections are still in ${XDG_STATE_HOME:-$HOME/.local/state}/verbs."
}

install_verbs() {
  command -v cargo >/dev/null || fail "Rust is not installed. Install it from https://rustup.rs"
  command -v systemctl >/dev/null || fail "Verbs needs a systemd user session."
  command -v pkg-config >/dev/null || fail "pkg-config is not installed. Install pkgconf with your package manager."
  if ! pkg-config --atleast-version=4.10 gtk4; then
    fail "GTK 4.10+ development headers are missing. Install gtk4-devel (Fedora) or libgtk-4-dev (Debian, Ubuntu)."
  fi

  cargo build --release --manifest-path "$repo/Cargo.toml"

  target="$repo/target/release"
  install -Dm755 "$target/verbs-broker" "$broker_bin"
  install -Dm755 "$target/verbs-prompter" "$helper_dir/verbs-prompter"
  install -Dm755 "$target/verbs-settings" "$helper_dir/verbs-settings"
  install -Dm644 "$repo/broker/data/nz.blair.VerbsSettings.desktop" "$settings_desktop"
  install -Dm644 "$repo/broker/data/nz.blair.Verbs.service" "$dbus_service"
  install -Dm644 "$repo/broker/data/verbs-broker.service" "$systemd_unit"

  reload_session
  systemctl --user try-restart verbs-broker.service

  echo "Installed Verbs. The broker starts when the first client calls it."
}

case "${1:-}" in
  "") install_verbs ;;
  --uninstall) uninstall ;;
  *) fail "unknown option $1. Use --uninstall or no option." ;;
esac
