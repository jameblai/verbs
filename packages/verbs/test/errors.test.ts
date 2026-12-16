import { expect, test } from "bun:test";
import { AccessDenied, Denied, RequestFailed } from "../src/index.ts";

test("errors carry a tag, structured fields and a message", () => {
  const denied = new Denied("Invoke");
  expect([denied._tag, denied.method, denied.message]).toEqual([
    "Denied",
    "Invoke",
    "the user denied Invoke",
  ]);
  const failed = new RequestFailed("RequestConnection", "failed", "no app");
  expect([failed._tag, failed.reason, failed.detail, failed.message]).toEqual([
    "RequestFailed",
    "failed",
    "no app",
    "RequestConnection ended: failed: no app",
  ]);
  expect(new AccessDenied("ListActions", "").message).toBe(
    "the broker denied ListActions",
  );
});
