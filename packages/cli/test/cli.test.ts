import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createProvider,
  defineAction,
  fail,
  fromJsonSchema,
  type Provider,
} from "@verbs/verbs";
import { describeDBus, startBroker, verbs, type Broker } from "./session.ts";

const HELLO = "org.example.Hello";
const ABSENT = "org.example.Absent";
const SCRIPT = ["--app-id", "org.example.Script"];
const providers = [
  { appId: HELLO, name: "Hello" },
  { appId: ABSENT, name: "Absent" },
];

let onSlowStart = (): void => undefined;
const actions = {
  greet: defineAction({
    title: "Greet",
    description: "Say hello to someone",
    input: fromJsonSchema<{ name: string }>({
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    }),
    confirmation: "none",
    handler: ({ name }) =>
      name === "" ? fail("Who should I greet?") : `Hello, ${name}!`,
  }),
  slow: defineAction({
    input: fromJsonSchema({ type: "object" }),
    confirmation: "none",
    handler: (_, { signal }) => {
      onSlowStart();
      return new Promise<string>((resolve) =>
        signal.addEventListener("abort", () => resolve("aborted")),
      );
    },
  }),
};

describeDBus("verbs", () => {
  test("exits 1 when the broker is not running", async () => {
    const run = await verbs([...SCRIPT, "apps"]);
    expect(run).toEqual({
      code: 1,
      stdout: "",
      stderr: "verbs: the Verbs broker is not running\n",
    });
  });

  describe("with a broker that allows", () => {
    let broker: Broker;
    let provider: Provider;

    beforeAll(async () => {
      broker = await startBroker("fixed:allow", providers);
      provider = await createProvider({ appId: HELLO, actions });
    });

    afterAll(async () => {
      await provider.close();
      await broker.stop();
    });

    test("apps lists providers", async () => {
      const run = await verbs([...SCRIPT, "apps"]);
      expect(run).toEqual({
        code: 0,
        stdout:
          "org.example.Absent  Absent\norg.example.Hello   Hello   running\n",
        stderr: "",
      });
    });

    test("without --app-id it calls the broker as nz.blair.VerbsCli", async () => {
      const run = await verbs(["apps", "--json"]);
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout)).toContainEqual(
        expect.objectContaining({ appId: HELLO, connected: false }),
      );
    });

    test("settings opens the settings window", async () => {
      expect(await verbs(["settings"])).toEqual({
        code: 0,
        stdout: "",
        stderr: "",
      });
      const end = Date.now() + 5000;
      while (broker.settingsInput() === "" && Date.now() < end)
        await Bun.sleep(20);
      expect(broker.settingsInput()).toStartWith('{"connections":[');
    });

    test("call before connecting is denied", async () => {
      expect((await verbs([...SCRIPT, "call", HELLO, "greet"])).code).toBe(5);
    });

    test("connect waits for the answer", async () => {
      expect(
        await verbs([...SCRIPT, "connect", HELLO, "--reason", "testing"]),
      ).toEqual({
        code: 0,
        stdout: `${HELLO}\n`,
        stderr: "",
      });
      const apps = await verbs([...SCRIPT, "--json", "apps"]);
      expect(JSON.parse(apps.stdout)).toContainEqual({
        appId: HELLO,
        name: "Hello",
        connected: true,
        running: true,
        pending: false,
      });
    });

    test("actions lists the approved actions", async () => {
      expect(await verbs([...SCRIPT, "actions", HELLO])).toEqual({
        code: 0,
        stdout: "greet  none  Greet\n  Say hello to someone\nslow  none\n",
        stderr: "",
      });
      const json = await verbs([...SCRIPT, "actions", HELLO, "--json"]);
      expect(JSON.parse(json.stdout)).toMatchObject([
        { name: "greet", confirmation: "none" },
        { name: "slow" },
      ]);
    });

    test("call prints the result", async () => {
      expect(
        await verbs([...SCRIPT, "call", HELLO, "greet", "--arg", "name=Ada"]),
      ).toEqual({
        code: 0,
        stdout: "Hello, Ada!\n",
        stderr: "",
      });
      const json = await verbs([
        ...SCRIPT,
        "--json",
        "call",
        HELLO,
        "greet",
        '{"name":"Ada"}',
      ]);
      expect(JSON.parse(json.stdout)).toEqual({
        content: [{ type: "text", text: "Hello, Ada!" }],
      });
    });

    test("a result with isError exits 6", async () => {
      expect(
        await verbs([...SCRIPT, "call", HELLO, "greet", "--arg", "name="]),
      ).toEqual({
        code: 6,
        stdout: "",
        stderr: "Who should I greet?\n",
      });
      const json = await verbs([
        ...SCRIPT,
        "call",
        HELLO,
        "greet",
        "--json",
        "--arg",
        "name=",
      ]);
      expect(json.code).toBe(6);
      expect(JSON.parse(json.stdout)).toMatchObject({ isError: true });
    });

    test("an unknown action is access denied", async () => {
      expect((await verbs([...SCRIPT, "call", HELLO, "nope"])).code).toBe(5);
    });

    test("a provider that is not running exits 4", async () => {
      const run = await verbs([...SCRIPT, "connect", ABSENT]);
      expect(run.code).toBe(4);
      expect(run.stderr).toBe(
        "verbs: RequestConnection ended: the provider is not running\n",
      );
    });

    test("Ctrl-C cancels the open call", async () => {
      const started = new Promise<void>((resolve) => (onSlowStart = resolve));
      const run = await verbs(
        [...SCRIPT, "--json", "call", HELLO, "slow"],
        async (cli) => {
          await started;
          cli.kill("SIGINT");
        },
      );
      expect(run.code).toBe(130);
      expect(JSON.parse(run.stderr)).toMatchObject({
        _tag: "Cancelled",
        method: "Invoke",
      });
    });

    test("an invalid app ID is a usage error", async () => {
      const run = await verbs([...SCRIPT, "actions", "not-an-app-id"]);
      expect(run.code).toBe(2);
      expect(run.stderr).toBe('verbs: not a valid app ID: "not-an-app-id"\n');
    });

    test("disconnect removes the connection", async () => {
      expect(await verbs([...SCRIPT, "--json", "disconnect", HELLO])).toEqual({
        code: 0,
        stdout: `{"appId":"${HELLO}"}\n`,
        stderr: "",
      });
      expect(
        (await verbs([...SCRIPT, "call", HELLO, "greet", "--arg", "name=Ada"]))
          .code,
      ).toBe(5);
    });
  });

  describe("with a broker that denies", () => {
    let broker: Broker;
    let provider: Provider;

    beforeAll(async () => {
      broker = await startBroker("fixed:deny", providers);
      provider = await createProvider({ appId: HELLO, actions });
    });

    afterAll(async () => {
      await provider.close();
      await broker.stop();
    });

    test("connect exits 3", async () => {
      expect(await verbs([...SCRIPT, "connect", HELLO])).toEqual({
        code: 3,
        stdout: "",
        stderr: "verbs: the user denied RequestConnection\n",
      });
      const json = await verbs([
        "--app-id",
        "org.example.Other",
        "--json",
        "connect",
        HELLO,
      ]);
      expect(json.code).toBe(3);
      expect(JSON.parse(json.stderr)).toEqual({
        _tag: "Denied",
        method: "RequestConnection",
        message: "the user denied RequestConnection",
      });
    });
  });
});
