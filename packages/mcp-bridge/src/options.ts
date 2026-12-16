import { parseArgs } from "node:util";

/** What the command line asks for. */
export type BridgeCommand =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Serve"; readonly appId: string | undefined };

/** A command line the bridge does not understand. */
export class InvalidCommandLine extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidCommandLine" as const;
}

/** Usage text for `verbs-mcp --help`. */
export const USAGE = `Usage: verbs-mcp [--app-id ID]

Serves the actions of connected Verbs providers as MCP tools over stdio.

  --app-id ID   Call SetName with ID, the MCP client's app ID. Needed when
                the MCP client is not a Flatpak and does not run in a systemd
                scope or service of its own. Defaults to $VERBS_APP_ID.
  -h, --help    Show this help.
`;

/**
 * Parses the command line and environment.
 *
 * @param args - The arguments after the program name.
 * @param env - The environment; only `VERBS_APP_ID` is read.
 * @returns The command, or `InvalidCommandLine`.
 */
export function parseCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
):
  | { readonly success: true; readonly data: BridgeCommand }
  | { readonly success: false; readonly error: InvalidCommandLine } {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: {
        "app-id": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
    if (values.help) return { success: true, data: { _tag: "Help" } };
    const appId = values["app-id"] ?? (env["VERBS_APP_ID"] || undefined);
    return { success: true, data: { _tag: "Serve", appId } };
  } catch (error) {
    return {
      success: false,
      error: new InvalidCommandLine(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      ),
    };
  }
}
