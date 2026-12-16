import { parseAppId } from "./actions.ts";
import { PROVIDER_INTERFACE } from "./constants.ts";

/** Fields of the `[Desktop Entry]` group written by {@link desktopEntry}. */
export interface DesktopEntryOptions {
  /** The app ID. The file must be installed as `<appId>.desktop`. */
  readonly appId: string;
  /** Display name, shown in prompts and by `ListApps`. */
  readonly name: string;
  /** Program and arguments to start the application, quoted as the Desktop Entry spec requires. */
  readonly exec: readonly string[];
  /** Icon name or absolute path. */
  readonly icon?: string;
  /** Tooltip text. */
  readonly comment?: string;
  /** Hide the entry from menus (`NoDisplay=true`); it still declares the provider. */
  readonly noDisplay?: boolean;
  /** Whether the app is D-Bus activatable (`DBusActivatable=true`). */
  readonly dbusActivatable?: boolean;
  /** Other interfaces to list in `Implements` besides the provider interface. */
  readonly implements?: readonly string[];
}

function escapeValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
}

function quoteArgument(arg: string): string {
  if (/^%[fFuUick]$/.test(arg)) return arg;
  return /^[A-Za-z0-9_\-.,/:=@+%]+$/.test(arg)
    ? arg.replaceAll("%", "%%")
    : `"${arg.replace(/["`$\\]/g, "\\$&").replaceAll("%", "%%")}"`;
}

/**
 * Generates a desktop file that declares the application as a provider with
 * `Implements=nz.blair.VerbsProvider1;`. Install it as
 * `$XDG_DATA_HOME/applications/<appId>.desktop` or the system equivalent.
 *
 * @param options - The fields of the desktop file.
 * @returns The file's text.
 * @throws {InvalidAppId} When the app ID is not a valid D-Bus bus name and so
 * cannot be a provider.
 */
export function desktopEntry(options: DesktopEntryOptions): string {
  const appId = parseAppId(options.appId);
  if (!appId.success) throw appId.error;
  const implementsList = [
    PROVIDER_INTERFACE,
    ...(options.implements ?? []).filter((i) => i !== PROVIDER_INTERFACE),
  ];
  const lines = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${escapeValue(options.name)}`,
    `Exec=${escapeValue(options.exec.map(quoteArgument).join(" "))}`,
  ];
  if (options.icon !== undefined)
    lines.push(`Icon=${escapeValue(options.icon)}`);
  if (options.comment !== undefined)
    lines.push(`Comment=${escapeValue(options.comment)}`);
  if (options.noDisplay) lines.push("NoDisplay=true");
  if (options.dbusActivatable) lines.push("DBusActivatable=true");
  lines.push(`Implements=${implementsList.map((i) => `${i};`).join("")}`);
  return lines.join("\n") + "\n";
}
