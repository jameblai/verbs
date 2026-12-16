import { describe } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connectClient, desktopEntry } from "@verbs/verbs";

/** D-Bus tests run only inside `bun run test:dbus`, which sets VERBS_DBUS_TESTS=1, never against a real session. */
export const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

const brokerPath =
  process.env["VERBS_BROKER"] ??
  resolve(import.meta.dir, "../../../target/debug/verbs-broker");
const mainPath = resolve(import.meta.dir, "../src/main.ts");

/** A real broker on the test bus that answers every prompt the same way. */
export interface Broker {
  /** What the broker sent its settings window, a fake that only records it. */
  settingsInput(): string;
  stop(): Promise<void>;
}

/** Starts the broker with providers declared by desktop files, and waits until it owns its bus name. */
export async function startBroker(
  prompter: "fixed:allow" | "fixed:deny",
  providers: readonly { appId: string; name: string }[],
): Promise<Broker> {
  const dir = mkdtempSync(join(tmpdir(), "verbs-cli-"));
  mkdirSync(join(dir, "data/applications"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  const settings = join(dir, "bin/verbs-settings");
  writeFileSync(settings, `#!/bin/sh\ncat >> "$0.log"\n`);
  chmodSync(settings, 0o755);
  for (const { appId, name } of providers)
    writeFileSync(
      join(dir, `data/applications/${appId}.desktop`),
      desktopEntry({ appId, name, exec: ["true"] }),
    );
  const broker = Bun.spawn(
    [
      brokerPath,
      "--prompter",
      prompter,
      "--state-dir",
      join(dir, "state"),
      "--helper-dir",
      join(dir, "bin"),
    ],
    {
      env: {
        ...process.env,
        XDG_DATA_HOME: join(dir, "data"),
        XDG_DATA_DIRS: join(dir, "none"),
        FLATPAK_SYSTEM_DIR: join(dir, "flatpak"),
        FLATPAK_USER_DIR: join(dir, "flatpak"),
        FLATPAK_CONFIG_DIR: join(dir, "flatpak"),
      },
      stderr: "inherit",
    },
  );
  await waitForBroker();
  return {
    settingsInput() {
      try {
        return readFileSync(`${settings}.log`, "utf8");
      } catch {
        return "";
      }
    },
    async stop() {
      broker.kill("SIGTERM");
      await broker.exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function waitForBroker(): Promise<void> {
  const client = await connectClient();
  try {
    const end = Date.now() + 10_000;
    while (client.brokerOwner === "") {
      if (Date.now() > end) throw new Error("the broker did not start");
      await Bun.sleep(20);
    }
  } finally {
    await client.close();
  }
}

/** What a run of the CLI printed and how it exited. */
export interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `verbs` with the given arguments. `whileRunning` gets the process, for example to send it SIGINT. */
export async function verbs(
  args: readonly string[],
  whileRunning?: (process: Bun.Subprocess) => Promise<void>,
): Promise<Run> {
  const cli = Bun.spawn([process.execPath, mainPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  await whileRunning?.(cli);
  const [code, stdout, stderr] = await Promise.all([
    cli.exited,
    new Response(cli.stdout).text(),
    new Response(cli.stderr).text(),
  ]);
  return { code, stdout, stderr };
}
