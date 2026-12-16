import { appIdToObjectPath, parseAppId } from "../src/actions.ts";
import {
  BROKER_BUS_NAME,
  BROKER_INTERFACE,
  BROKER_OBJECT_PATH,
  PROVIDER_INTERFACE,
} from "../src/constants.ts";
import {
  MessageType,
  replyError,
  replyReturn,
  Variant,
  type Bus,
  type DBusMessage,
} from "../src/dbus.ts";
import {
  nameOwner,
  newBus,
  rawCall,
  rawDaemon,
  releaseName,
  sendBrokerSignal,
} from "./bus.ts";
import { stringAt, unwrap } from "./result-assertions.ts";

type BrokerMethod = (msg: DBusMessage, broker: FakeBroker) => void;

export class FakeBroker {
  calls: DBusMessage[] = [];

  private constructor(
    readonly bus: Bus,
    readonly handlers: Record<string, BrokerMethod>,
    public uniqueName = "",
  ) {}

  static async start(
    handlers: Record<string, BrokerMethod> = {},
  ): Promise<FakeBroker> {
    const broker = new FakeBroker(await newBus(), handlers);
    broker.bus.addMethodHandler((msg: DBusMessage) => {
      if (
        msg.type !== MessageType.METHOD_CALL ||
        msg.path !== BROKER_OBJECT_PATH ||
        msg.interface !== BROKER_INTERFACE
      )
        return false;
      broker.calls.push(msg);
      const h = broker.handlers[msg.member];
      if (h) h(msg, broker);
      else if (msg.member === "ListApps")
        replyReturn(broker.bus, msg, "a(sa{sv})", [[]]);
      else if (msg.member === "ListActions")
        replyReturn(broker.bus, msg, "s", ["[]"]);
      else replyReturn(broker.bus, msg);
      return true;
    });
    const reply = await rawDaemon(broker.bus, "RequestName", "su", [
      BROKER_BUS_NAME,
      4,
    ]);
    if (reply.body[0] !== 1)
      throw new Error(`could not own ${BROKER_BUS_NAME}`);
    broker.uniqueName = await nameOwner(broker.bus, BROKER_BUS_NAME);
    return broker;
  }

  members(): string[] {
    return this.calls.map((c) => c.member);
  }

  callsTo(member: string): DBusMessage[] {
    return this.calls.filter((c) => c.member === member);
  }

  lastCall(): DBusMessage {
    const last = this.calls.at(-1);
    if (!last) throw new Error("the broker has no calls");
    return last;
  }

  reply(msg: DBusMessage, signature = "", body: unknown[] = []): void {
    replyReturn(this.bus, msg, signature, body);
  }

  error(msg: DBusMessage, name: string, text: string): void {
    replyError(this.bus, msg, name, text);
  }

  finished(
    destination: string,
    requestId: string,
    status: number,
    results: Record<string, unknown>,
  ): void {
    sendBrokerSignal(this.bus, destination, "Finished", "sua{sv}", [
      requestId,
      status,
      results,
    ]);
  }

  callProvider(
    destination: string,
    path: string,
    member: string,
    signature: string,
    body: unknown[],
  ): Promise<DBusMessage> {
    return rawCall(this.bus, {
      destination,
      path,
      interface: PROVIDER_INTERFACE,
      member,
      signature,
      body,
    });
  }

  forwardInvokes(): void {
    this.handlers["Invoke"] = async (msg) => {
      this.reply(msg);
      const requestId = stringAt(msg.body, 0);
      try {
        const appId = unwrap(parseAppId(stringAt(msg.body, 1)));
        const owner = await nameOwner(this.bus, appId);
        const context = {
          caller_app_id: new Variant("s", "org.example.Client"),
        };
        const reply = await this.callProvider(
          owner,
          appIdToObjectPath(appId),
          "Invoke",
          "sssa{sv}",
          ["call-1", stringAt(msg.body, 2), stringAt(msg.body, 3), context],
        );
        this.finished(msg.sender, requestId, 0, {
          result: new Variant("s", reply.body[0]),
        });
      } catch {
        this.finished(msg.sender, requestId, 2, {
          reason: new Variant("s", "failed"),
        });
      }
    };
  }

  async stop(): Promise<void> {
    await releaseName(this.bus, BROKER_BUS_NAME).catch(() => undefined);
    this.bus.disconnect();
  }
}
