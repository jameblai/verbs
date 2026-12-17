import { InvalidAppId } from "./errors.ts";
import { err, ok, type Result } from "./result.ts";

declare const appIdBrand: unique symbol;

export type AppId = string & { readonly [appIdBrand]: true };

function isValidBusName(name: string): name is AppId {
  const elements = name.split(".");
  return (
    name.length <= 255 &&
    elements.length >= 2 &&
    elements.every((element) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(element))
  );
}

export function parseAppId(appId: string): Result<AppId, InvalidAppId> {
  return isValidBusName(appId) ? ok(appId) : err(new InvalidAppId(appId));
}

export function appIdToObjectPath(appId: AppId): string {
  return "/" + appId.replaceAll(".", "/").replaceAll("-", "_");
}
