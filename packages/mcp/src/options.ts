import { parseArgs } from "node:util";
import { err, ok, type Result } from "@useverbs/sdk";

export type BridgeCommand =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Serve"; readonly appId: string | undefined };

export class InvalidCommandLine extends Error {
  readonly _tag = "InvalidCommandLine" as const;
}

export const USAGE = `Usage: verbs-mcp [--app-id ID]

Serves fixed MCP tools for discovering and calling Verbs actions over stdio.

  --app-id ID   Call SetName with ID, the MCP client's app ID. Needed when
                the MCP client is not a Flatpak and does not run in a systemd
                scope or service of its own. Defaults to $VERBS_APP_ID.
  -h, --help    Show this help.
`;

export function parseCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Result<BridgeCommand, InvalidCommandLine> {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: {
        "app-id": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
    if (values.help) return ok({ _tag: "Help" });
    const appId = values["app-id"] ?? (env["VERBS_APP_ID"] || undefined);
    return ok({ _tag: "Serve", appId });
  } catch (error) {
    return err(
      new InvalidCommandLine(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      ),
    );
  }
}
