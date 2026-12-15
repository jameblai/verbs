/**
 * @verbs/verbs: Verbs 0.1 providers and clients over D-Bus.
 *
 * - Shared logic without D-Bus: constants, action-definition checks
 *   (Section 5.2), argument checks (Section 9.3) and types.
 * - Provider side: {@link createProvider}.
 * - Client side: {@link connectClient}.
 */
export * from "./constants.ts";
export * from "./types.ts";
export { checkArguments, codePointLength, utf8Length, type ArgumentsCheck } from "./json.ts";
export {
  appIdToObjectPath,
  effectiveConfirmation,
  filterActions,
  findActionListProblems,
  isRecommendedActionName,
  isValidActionName,
  isValidBusName,
  type KeptAction,
} from "./actions.ts";
export { desktopEntry, type DesktopEntryOptions } from "./desktop.ts";
export { VerbsDBusError, VerbsRequestError } from "./errors.ts";
export type { BusOptions } from "./dbus.ts";
export {
  createProvider,
  PROVIDER_INTERFACE_XML,
  type ActionHandler,
  type InvokeContext,
  type Provider,
  type ProviderOptions,
} from "./provider.ts";
export {
  connectClient,
  type AppInfo,
  type Client,
  type ClientEvents,
  type ClientOptions,
  type InvokeOptions,
  type RequestConnectionOptions,
} from "./client.ts";
