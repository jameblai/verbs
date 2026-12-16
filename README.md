<div align="center">

# Verbs

Let AI assistants use your Linux apps safely.

[Documentation](https://verbs.blair.nz)

</div>

Verbs connects Claude and other assistants to the apps already signed in on your desktop over D-Bus, through a user-session broker that shows a system prompt before risky actions run.

<table>
  <tr>
    <td align="center">
      <img src="docs/public/screenshots/chooser-prompt.png" alt="Chooser prompt" width="320" /><br />
      <sub>Pick a running app</sub>
    </td>
    <td align="center">
      <img src="docs/public/screenshots/connection-prompt.png" alt="Connection prompt" width="320" /><br />
      <sub>Approve actions by confirmation level</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/public/screenshots/call-prompt.png" alt="Call prompt" width="320" /><br />
      <sub>Review exact arguments before risky calls</sub>
    </td>
    <td align="center">
      <img src="docs/public/screenshots/settings.png" alt="Settings window" width="320" /><br />
      <sub>Inspect and revoke saved connections</sub>
    </td>
  </tr>
</table>

## Build from source

Building and checking Verbs requires Bun, Rust, GTK 4 development headers and D-Bus.

```sh
bun install
cargo build
bun run check
```

Read [the documentation](https://verbs.blair.nz) to install the broker, connect the MCP bridge or expose actions in TypeScript.
