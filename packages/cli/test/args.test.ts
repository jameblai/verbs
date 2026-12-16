import { expect, test } from "bun:test";
import {
  helpText,
  parseInvocation,
  type Command,
  type CommandKind,
} from "../src/args.ts";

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

test("connect keeps its reason; other commands take only an app ID", () => {
  expect(command("connect", "org.example.App", "--reason", "to sync")).toEqual({
    kind: "connect",
    appId: "org.example.App",
    reason: "to sync",
  });
  expect(command("disconnect", "org.example.App")).toEqual({
    kind: "disconnect",
    appId: "org.example.App",
  });
});

test("--help anywhere asks for help, about the command if one is given", () => {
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

test("usage errors are UsageError values", () => {
  expect(usageError("frobnicate")).toBe("unknown command: frobnicate");
  const invalid: string[][] = [
    [],
    ["apps", "extra"],
    ["connect"],
    ["actions", "a.b", "c"],
    ["call", "a.b"],
    ["call", "a.b", "go", "[1]"],
    ["call", "a.b", "go", "{", "x"],
    ["call", "a.b", "go", "{}", "--arg", "a=1"],
    ["call", "a.b", "go", "--arg", "a=1", "--arg", "a:=2"],
    ["call", "a.b", "go", "--arg", "novalue"],
    ["call", "a.b", "go", "--arg", ":=1"],
    ["call", "a.b", "go", "--arg", "n:=nope"],
    ["apps", "--arg", "a=1"],
    ["actions", "a.b", "--reason", "x"],
    ["apps", "--bogus"],
  ];
  for (const argv of invalid) {
    const parsed = parseInvocation(argv);
    expect(parsed.success || parsed.error._tag).toBe("UsageError");
  }
});

test("help shows a command exactly the options it accepts", () => {
  const commands: [CommandKind, string[]][] = [
    ["apps", ["apps"]],
    ["settings", ["settings"]],
    ["connect", ["connect", "a.b"]],
    ["disconnect", ["disconnect", "a.b"]],
    ["actions", ["actions", "a.b"]],
    ["call", ["call", "a.b", "go"]],
  ];
  const commandOptions: [string, string][] = [
    ["--reason", "x"],
    ["--arg", "a=1"],
  ];
  for (const [kind, argv] of commands)
    for (const [option, value] of commandOptions)
      expect({ kind, option, shown: helpText(kind).includes(option) }).toEqual({
        kind,
        option,
        shown: parseInvocation([...argv, option, value]).success,
      });
  for (const [option] of commandOptions)
    expect(helpText()).not.toContain(option);
});
