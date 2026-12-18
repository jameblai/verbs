---
title: Install
description: Build the broker from source and install it in your Linux desktop session.
---

The broker is the Verbs service that runs in your desktop session.

## Install the broker

Clone the repository and run the install script:

```sh
git clone https://git.blair.nz/jamesblair/verbs
cd verbs
./install.sh
```

The script builds the broker and installs it for your user, with the programs in `~/.local`. You don't need to start anything: the broker starts by itself the first time an assistant or script calls it.

Check that it works by opening the settings window with the [CLI](/start/cli):

```sh
npx @useverbs/cli@latest settings
```

You can also open **Verbs Settings** from your desktop menu.

## Update

Pull the latest changes and run the script again. It restarts the broker if it is running.

```sh
git pull
./install.sh
```

## Uninstall

```sh
./install.sh --uninstall
```

This removes the programs and session files but keeps your saved connections in `~/.local/state/verbs`. Delete that folder too to remove them.
