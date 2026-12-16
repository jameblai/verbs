import { expect, test } from "bun:test";
import {
  BrokerGone,
  BusFailed,
  Denied,
  InvalidAppId,
  isConnectClientError,
  isCreateProviderError,
  NameRejected,
  NameTaken,
} from "../src/index.ts";

test("the setup guards tell their own errors apart from unexpected ones", () => {
  const bus = new BusFailed("connect", new Error("cut"));
  expect(isCreateProviderError(new NameTaken("org.example.App"))).toBe(true);
  expect(isCreateProviderError(bus)).toBe(true);
  expect(isCreateProviderError(new BrokerGone("not-running"))).toBe(false);
  expect(isConnectClientError(new NameRejected("a.b", "x", ""))).toBe(true);
  expect(isConnectClientError(new InvalidAppId("firefox"))).toBe(true);
  expect(isConnectClientError(new NameTaken("org.example.App"))).toBe(false);
  for (const unexpected of [new Error("x"), new Denied("Invoke"), "x"]) {
    expect(isCreateProviderError(unexpected)).toBe(false);
    expect(isConnectClientError(unexpected)).toBe(false);
  }
});
