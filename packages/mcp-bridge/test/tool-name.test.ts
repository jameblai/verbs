import { expect, test } from "bun:test";
import { nameTools } from "../src/tool-name.ts";

const names = (...refs: [string, string][]) => [
  ...nameTools(refs.map(([appId, action]) => ({ appId, action }))).keys(),
];

test("joins the app ID and action with __, replacing other characters", () => {
  expect(
    names(["org.example.Mail", "send"], ["org.example.Mail", "a b.c"]),
  ).toEqual(["org_example_Mail__send", "org_example_Mail__a_b_c"]);
});

test("every name is valid for MCP", () => {
  const long = "x".repeat(300);
  for (const name of names(
    ["org.example.Mail", long],
    ["org.example.Mail", "ünïcødé ✓"],
  ))
    expect(name).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
});

test("shared names get a stable hash of app ID and action", () => {
  const forward = names(["org.example.a_b", "c"], ["org.example.a.b", "c"]);
  expect(new Set(forward).size).toBe(2);
  for (const name of forward)
    expect(name).toMatch(/^org_example_a_b__c_[0-9a-f]{8}$/);
  expect(names(["org.example.a.b", "c"], ["org.example.a_b", "c"])).toEqual(
    forward.toReversed(),
  );
});

test("names that still clash are left out", () => {
  const [hashed] = names(["org.example.A", "x"], ["org.example.A", "x"]);
  expect(hashed).toBeUndefined();
});

test("too long names are truncated and hashed", () => {
  const [name] = names(["org.example.Mail", "y".repeat(200)]);
  expect(name).toHaveLength(128);
  expect(name).toMatch(/^org_example_Mail__y+_[0-9a-f]{8}$/);
});
