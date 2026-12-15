/**
 * Desktop file helper for providers (Section 4.1).
 */
import { isValidBusName } from "./actions.ts";
import { PROVIDER_INTERFACE } from "./constants.ts";

/** Fields of the `[Desktop Entry]` group written by {@link desktopEntry}. */
export interface DesktopEntryOptions {
  /** The app ID. The file must be installed as `<appId>.desktop`. */
  appId: string;
  /** Display name, shown in prompts and by `ListApps`. */
  name: string;
  /** Command line to start the application. */
  exec: string;
  /** Icon name or absolute path. */
  icon?: string;
  comment?: string;
  /** Hide the entry from menus (`NoDisplay=true`); it still declares the provider. */
  noDisplay?: boolean;
  /** Whether the app is D-Bus activatable (`DBusActivatable=true`). */
  dbusActivatable?: boolean;
  /** Other interfaces to list in `Implements` besides the provider interface. */
  implements?: string[];
}

function escapeValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t");
}

/**
 * Generates a desktop file that declares the application as a Verbs
 * provider with `Implements=nz.blair.VerbsProvider1;`. Install it as
 * `$XDG_DATA_HOME/applications/<appId>.desktop` (or the system equivalent);
 * the broker finds providers by this entry.
 */
export function desktopEntry(options: DesktopEntryOptions): string {
  if (!isValidBusName(options.appId)) {
    throw new TypeError(`app ID ${JSON.stringify(options.appId)} is not a valid D-Bus bus name, so it cannot be a provider`);
  }
  const implementsList = [PROVIDER_INTERFACE, ...(options.implements ?? []).filter((i) => i !== PROVIDER_INTERFACE)];
  const lines = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${escapeValue(options.name)}`,
    `Exec=${escapeValue(options.exec)}`,
  ];
  if (options.icon !== undefined) lines.push(`Icon=${escapeValue(options.icon)}`);
  if (options.comment !== undefined) lines.push(`Comment=${escapeValue(options.comment)}`);
  if (options.noDisplay) lines.push("NoDisplay=true");
  if (options.dbusActivatable) lines.push("DBusActivatable=true");
  lines.push(`Implements=${implementsList.map((i) => `${i};`).join("")}`);
  return lines.join("\n") + "\n";
}
