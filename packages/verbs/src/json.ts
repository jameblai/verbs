import { Limits } from "./constants.ts";

export type ArgumentsCheck = { ok: true } | { ok: false; error: string };

export function checkArguments(text: string): ArgumentsCheck {
  if (utf8Length(text) > Limits.argumentsBytes)
    return {
      ok: false,
      error: `arguments exceed ${Limits.argumentsBytes} bytes`,
    };
  try {
    new StrictJsonChecker(text).checkDocument();
    return { ok: true };
  } catch (e) {
    if (e instanceof JsonCheckError) return { ok: false, error: e.message };
    throw e;
  }
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (isHighSurrogate(c) && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};
const LITERALS: Record<string, string> = { t: "true", f: "false", n: "null" };

class JsonCheckError extends Error {}

class StrictJsonChecker {
  #pos = 0;

  constructor(readonly text: string) {}

  checkDocument(): void {
    this.#skipWhitespace();
    if (this.text[this.#pos] !== "{")
      this.#fail("arguments must be a JSON object");
    this.#value(1);
    this.#skipWhitespace();
    if (this.#pos !== this.text.length)
      this.#fail("unexpected data after the JSON value");
  }

  #fail(message: string): never {
    throw new JsonCheckError(`${message} at offset ${this.#pos}`);
  }

  #skipWhitespace(): void {
    while (" \t\n\r".includes(this.text[this.#pos] ?? "x")) this.#pos++;
  }

  #value(depth: number): void {
    this.#skipWhitespace();
    const c = this.text[this.#pos] ?? "";
    if (c === "{" || c === "[") return this.#container(depth, c === "{");
    if (c === '"') return void this.#unescapedString();
    const literal = LITERALS[c];
    if (literal !== undefined) {
      if (!this.text.startsWith(literal, this.#pos))
        this.#fail("invalid literal");
      this.#pos += literal.length;
      return;
    }
    const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
    number.lastIndex = this.#pos;
    if (!number.exec(this.text)) this.#fail("invalid JSON value");
    this.#pos = number.lastIndex;
  }

  #container(depth: number, isObject: boolean): void {
    if (depth > Limits.argumentsDepth)
      this.#fail(`nesting deeper than ${Limits.argumentsDepth} levels`);
    const close = isObject ? "}" : "]";
    const keys = new Set<string>();
    this.#pos++;
    this.#skipWhitespace();
    if (this.text[this.#pos] === close) {
      this.#pos++;
      return;
    }
    for (;;) {
      if (isObject) {
        this.#skipWhitespace();
        if (this.text[this.#pos] !== '"') this.#fail("expected an object key");
        const key = this.#unescapedString();
        if (keys.has(key)) this.#fail(`duplicate key ${JSON.stringify(key)}`);
        keys.add(key);
        this.#skipWhitespace();
        if (this.text[this.#pos] !== ":") this.#fail("expected ':'");
        this.#pos++;
      }
      this.#value(depth + 1);
      this.#skipWhitespace();
      const c = this.text[this.#pos++];
      if (c === close) return;
      if (c !== ",") this.#fail(`expected ',' or '${close}'`);
    }
  }

  #unescapedString(): string {
    const t = this.text;
    this.#pos++;
    let out = "";
    for (;;) {
      if (this.#pos >= t.length) this.#fail("unterminated string");
      const c = t.charCodeAt(this.#pos);
      if (c === 0x22) {
        this.#pos++;
        return out;
      }
      if (c < 0x20) this.#fail("unescaped control character in string");
      if (c === 0x5c) {
        out += this.#escape();
      } else if (
        isHighSurrogate(c) &&
        isLowSurrogate(t.charCodeAt(this.#pos + 1))
      ) {
        out += t.slice(this.#pos, this.#pos + 2);
        this.#pos += 2;
      } else {
        if (isHighSurrogate(c) || isLowSurrogate(c))
          this.#fail("unpaired surrogate");
        out += t[this.#pos++];
      }
    }
  }

  #escape(): string {
    const e = this.text[this.#pos + 1] ?? "";
    const simple = ESCAPES[e];
    if (simple === undefined && e !== "u") this.#fail("invalid escape");
    this.#pos += 2;
    if (simple !== undefined) return simple;
    const unit = this.#hex4();
    if (!isHighSurrogate(unit)) {
      if (isLowSurrogate(unit)) this.#fail("unpaired surrogate escape");
      return String.fromCharCode(unit);
    }
    if (!this.text.startsWith("\\u", this.#pos))
      this.#fail("unpaired surrogate escape");
    this.#pos += 2;
    const low = this.#hex4();
    if (!isLowSurrogate(low)) this.#fail("unpaired surrogate escape");
    return String.fromCharCode(unit, low);
  }

  #hex4(): number {
    const hex = this.text.slice(this.#pos, this.#pos + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.#fail("invalid \\u escape");
    this.#pos += 4;
    return parseInt(hex, 16);
  }
}
