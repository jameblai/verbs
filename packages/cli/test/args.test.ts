import { expect, test } from "bun:test";
import { helpText, parseInvocation, type Command } from "../src/args.ts";

const command = (...argv: string[]): Command => {
  const parsed = parseInvocation(argv);
  if (!parsed.success) throw parsed.error;
  return parsed.data.command;
};
const usageError = (...argv: string[]): string => {
  const parsed = parseInvocation(argv);
  if (parsed.success) throw new Error(`parsed ${JSON.stringify(parsed.data)}`);
  return parsed.error.message;
};
const callArguments = (...argv: string[]): string => {
  const parsed = command("call", "org.example.App", "go", ...argv);
  if (parsed.kind !== "call") throw new Error("not a call");
  return parsed.arguments;
};

test("global options go anywhere, and the app ID defaults to nz.blair.VerbsCli", () => {
  expect(
    parseInvocation(["apps", "--json", "--app-id", "org.example.Script"]),
  ).toEqual({
    success: true,
    data: {
      command: { kind: "apps" },
      output: "json",
      appId: "org.example.Script",
    },
  });
  expect(parseInvocation(["apps"])).toEqual({
    success: true,
    data: {
      command: { kind: "apps" },
      output: "text",
      appId: "nz.blair.VerbsCli",
    },
  });
});

test("settings takes no arguments", () => {
  expect(command("settings")).toEqual({ kind: "settings" });
});

test("commands with an app ID", () => {
  expect(command("connect", "org.example.App", "--reason", "to sync")).toEqual({
    kind: "connect",
    appId: "org.example.App",
    reason: "to sync",
  });
  expect(command("disconnect", "org.example.App")).toEqual({
    kind: "disconnect",
    appId: "org.example.App",
  });
  expect(command("actions", "org.example.App")).toEqual({
    kind: "actions",
    appId: "org.example.App",
  });
  expect(command("help", "--help")).toEqual({ kind: "help" });
  expect(command("-h")).toEqual({ kind: "help" });
  expect(command("call", "--help")).toEqual({ kind: "help", topic: "call" });
});

test("call takes JSON unchanged", () => {
  expect(
    command(
      "call",
      "org.example.App",
      "go",
      '{"n": 12345678901234567890}',
      "--reason",
      "why",
    ),
  ).toEqual({
    kind: "call",
    appId: "org.example.App",
    action: "go",
    arguments: '{"n": 12345678901234567890}',
    reason: "why",
  });
  expect(callArguments()).toBe("{}");
});

test("call builds JSON from --arg", () => {
  expect(
    callArguments(
      "--arg",
      "name=Ada",
      "--arg",
      "n:=12345678901234567890",
      "--arg",
      "tags:=[1, true]",
    ),
  ).toBe('{"name":"Ada","n":12345678901234567890,"tags":[1, true]}');
  expect(
    callArguments("--arg", "eq=a=b", "--arg", "empty=", "--arg", 's:="x"'),
  ).toBe('{"eq":"a=b","empty":"","s":"x"}');
});

test("usage errors", () => {
  expect(usageError()).toBe("missing command");
  expect(usageError("frobnicate")).toBe("unknown command: frobnicate");
  expect(usageError("apps", "extra")).toBe("unexpected argument: extra");
  expect(usageError("settings", "extra")).toBe("unexpected argument: extra");
  expect(usageError("connect")).toBe("connect needs <app-id>");
  expect(usageError("actions", "a.b", "c")).toBe("unexpected argument: c");
  expect(usageError("call", "a.b")).toBe("call needs <app-id> <action>");
  expect(usageError("call", "a.b", "go", "[1]")).toBe(
    "arguments are not a JSON object: [1]",
  );
  expect(usageError("call", "a.b", "go", "{", "x")).toBe(
    "unexpected argument: x",
  );
  expect(usageError("call", "a.b", "go", "{}", "--arg", "a=1")).toBe(
    "give arguments as JSON or with --arg, not both",
  );
  expect(usageError("call", "a.b", "go", "--arg", "a=1", "--arg", "a:=2")).toBe(
    "--arg a given twice",
  );
  expect(usageError("call", "a.b", "go", "--arg", "novalue")).toBe(
    "--arg needs key=value or key:=JSON: novalue",
  );
  expect(usageError("call", "a.b", "go", "--arg", ":=1")).toBe(
    "--arg needs a key: :=1",
  );
  expect(usageError("call", "a.b", "go", "--arg", "n:=nope")).toBe(
    "--arg n:= is not JSON: nope",
  );
  expect(usageError("apps", "--arg", "a=1")).toBe("--arg is only for call");
  expect(usageError("actions", "a.b", "--reason", "x")).toBe(
    "--reason is only for connect and call",
  );
  expect(usageError("apps", "--bogus")).toContain("--bogus");
});

test("help lists every command and only the global options", () => {
  const help = helpText();
  for (const kind of [
    "apps",
    "connect",
    "disconnect",
    "actions",
    "call",
    "settings",
  ])
    expect(help).toContain(`  ${kind}`);
  expect(help).toContain("--app-id ID");
  expect(help).not.toContain("--reason");
  expect(help).not.toContain("--arg");
});

test("command help adds that command's own options", () => {
  expect(helpText("call")).toContain("--arg key=value");
  expect(helpText("call")).toContain("--reason TEXT");
  expect(helpText("connect")).toContain("--reason TEXT");
  expect(helpText("connect")).not.toContain("--arg");
  expect(helpText("apps")).not.toContain("--reason");
});
