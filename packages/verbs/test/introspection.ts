export interface IfaceShape {
  methods: Record<string, { name: string; type: string; direction: string }[]>;
  signals: Record<string, { name: string; type: string }[]>;
  properties: Record<string, { type: string; access: string }>;
}

function attribute(attrs: ReadonlyMap<string, string>, name: string): string {
  const value = attrs.get(name);
  if (value === undefined) throw new Error(`missing attribute ${name}`);
  return value;
}

export function parseIntrospection(xml: string): Record<string, IfaceShape> {
  const clean = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/g, "");
  const out: Record<string, IfaceShape> = {};
  let iface: IfaceShape | undefined;
  let member:
    | { kind: "method"; args: IfaceShape["methods"][string] }
    | { kind: "signal"; args: IfaceShape["signals"][string] }
    | undefined;
  for (const [, close, tag, attrText = "", selfClose] of clean.matchAll(
    /<(\/?)([\w:]+)([^>]*?)(\/?)>/g,
  )) {
    const attrs = new Map(
      [...attrText.matchAll(/([\w:]+)="([^"]*)"/g)].flatMap(
        ([, key, value]): [string, string][] =>
          key === undefined || value === undefined ? [] : [[key, value]],
      ),
    );
    if (close) {
      if (tag === "interface") iface = undefined;
      if (tag === "method" || tag === "signal") member = undefined;
      continue;
    }
    if (tag === "interface") {
      const shape: IfaceShape = { methods: {}, signals: {}, properties: {} };
      out[attribute(attrs, "name")] = shape;
      iface = selfClose ? undefined : shape;
    } else if (tag === "method" && iface) {
      const args: IfaceShape["methods"][string] = [];
      iface.methods[attribute(attrs, "name")] = args;
      member = selfClose ? undefined : { kind: "method", args };
    } else if (tag === "signal" && iface) {
      const args: IfaceShape["signals"][string] = [];
      iface.signals[attribute(attrs, "name")] = args;
      member = selfClose ? undefined : { kind: "signal", args };
    } else if (tag === "arg" && member) {
      const name = attribute(attrs, "name");
      const type = attribute(attrs, "type");
      if (member.kind === "method")
        member.args.push({
          name,
          type,
          direction: attrs.get("direction") ?? "in",
        });
      else member.args.push({ name, type });
    } else if (tag === "property" && iface) {
      iface.properties[attribute(attrs, "name")] = {
        type: attribute(attrs, "type"),
        access: attribute(attrs, "access"),
      };
    }
  }
  return out;
}
