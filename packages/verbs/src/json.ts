/**
 * Strict JSON checks for call arguments (Section 9.3), without D-Bus.
 */
import { Limits } from "./constants.ts";

/** Outcome of {@link checkArguments}. */
export type ArgumentsCheck = { ok: true } | { ok: false; error: string };

/**
 * Checks a client's argument string as the broker must (Section 9.3): a JSON
 * object (RFC 8259) of at most 1 MiB in UTF-8, with no duplicate keys at any
 * level (compared after unescaping), no unpaired surrogates and no nesting
 * deeper than 64 levels. The string itself is never changed, so numbers stay
 * exactly as written.
 */
export function checkArguments(text: string): ArgumentsCheck {
  if (utf8Length(text) > Limits.argumentsBytes) {
    return { ok: false, error: `arguments exceed ${Limits.argumentsBytes} bytes` };
  }
  try {
    new StrictJsonChecker(text, Limits.argumentsDepth).checkDocument();
    return { ok: true };
  } catch (e) {
    if (e instanceof JsonCheckError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Length of a string in bytes of UTF-8. Unpaired surrogates count as U+FFFD. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** Length of a string in Unicode code points (Section 1). */
export function codePointLength(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

function isHighSurrogate(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}
function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

class JsonCheckError extends Error {}

/**
 * Recursive-descent checker for RFC 8259 JSON. Recursion is bounded by the
 * depth limit, so hostile input cannot overflow the stack.
 */
class StrictJsonChecker {
  #pos = 0;
  readonly #text: string;
  readonly #maxDepth: number;

  constructor(text: string, maxDepth: number) {
    this.#text = text;
    this.#maxDepth = maxDepth;
  }

  checkDocument(): void {
    this.#skipWhitespace();
    if (this.#text[this.#pos] !== "{") this.#fail("arguments must be a JSON object");
    this.#value(1);
    this.#skipWhitespace();
    if (this.#pos !== this.#text.length) this.#fail("unexpected data after the JSON value");
  }

  #fail(message: string): never {
    throw new JsonCheckError(`${message} at offset ${this.#pos}`);
  }

  #skipWhitespace(): void {
    const t = this.#text;
    while (this.#pos < t.length) {
      const c = t[this.#pos];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") this.#pos++;
      else break;
    }
  }

  // SPEC-QUESTION: Section 9.3 says "no nesting deeper than 64 levels"
  // without defining a level. Read here as container depth: the top-level
  // object is level 1, each object or array inside a container is one level
  // deeper, and scalars add no level, so 64 nested objects are accepted and
  // 65 are not. conformance/arguments.json "array depth counts" agrees; its
  // "depth 64" and "depth 65" strings are not valid JSON (one more "}" than
  // "{"), so they cannot settle the question.
  /** Checks one value; `depth` is the level a container starting here would have. */
  #value(depth: number): void {
    this.#skipWhitespace();
    const c = this.#text[this.#pos];
    switch (c) {
      case "{":
        return this.#object(depth);
      case "[":
        return this.#array(depth);
      case '"':
        this.#string();
        return;
      case "t":
        return this.#literal("true");
      case "f":
        return this.#literal("false");
      case "n":
        return this.#literal("null");
      default:
        if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) return this.#number();
        this.#fail("invalid JSON value");
    }
  }

  #object(depth: number): void {
    if (depth > this.#maxDepth) this.#fail(`nesting deeper than ${this.#maxDepth} levels`);
    this.#pos++; // {
    const keys = new Set<string>();
    this.#skipWhitespace();
    if (this.#text[this.#pos] === "}") {
      this.#pos++;
      return;
    }
    for (;;) {
      this.#skipWhitespace();
      if (this.#text[this.#pos] !== '"') this.#fail("expected an object key");
      const key = this.#string();
      if (keys.has(key)) this.#fail(`duplicate key ${JSON.stringify(key)}`);
      keys.add(key);
      this.#skipWhitespace();
      if (this.#text[this.#pos] !== ":") this.#fail("expected ':'");
      this.#pos++;
      this.#value(depth + 1);
      this.#skipWhitespace();
      const c = this.#text[this.#pos];
      this.#pos++;
      if (c === "}") return;
      if (c !== ",") this.#fail("expected ',' or '}'");
    }
  }

  #array(depth: number): void {
    if (depth > this.#maxDepth) this.#fail(`nesting deeper than ${this.#maxDepth} levels`);
    this.#pos++; // [
    this.#skipWhitespace();
    if (this.#text[this.#pos] === "]") {
      this.#pos++;
      return;
    }
    for (;;) {
      this.#value(depth + 1);
      this.#skipWhitespace();
      const c = this.#text[this.#pos];
      this.#pos++;
      if (c === "]") return;
      if (c !== ",") this.#fail("expected ',' or ']'");
    }
  }

  #literal(word: string): void {
    if (!this.#text.startsWith(word, this.#pos)) this.#fail("invalid literal");
    this.#pos += word.length;
  }

  #number(): void {
    const match = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
    match.lastIndex = this.#pos;
    if (!match.exec(this.#text)) this.#fail("invalid number");
    this.#pos = match.lastIndex;
  }

  /** Parses a string and returns its unescaped value. */
  #string(): string {
    const t = this.#text;
    this.#pos++; // opening quote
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
        continue;
      }
      if (isHighSurrogate(c)) {
        if (!isLowSurrogate(t.charCodeAt(this.#pos + 1))) this.#fail("unpaired surrogate");
        out += t.slice(this.#pos, this.#pos + 2);
        this.#pos += 2;
        continue;
      }
      if (isLowSurrogate(c)) this.#fail("unpaired surrogate");
      out += t[this.#pos];
      this.#pos++;
    }
  }

  #escape(): string {
    const t = this.#text;
    const e = t[this.#pos + 1];
    this.#pos += 2;
    switch (e) {
      case '"':
        return '"';
      case "\\":
        return "\\";
      case "/":
        return "/";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u": {
        const unit = this.#hex4();
        if (isLowSurrogate(unit)) this.#fail("unpaired surrogate escape");
        if (!isHighSurrogate(unit)) return String.fromCharCode(unit);
        if (t[this.#pos] !== "\\" || t[this.#pos + 1] !== "u") this.#fail("unpaired surrogate escape");
        this.#pos += 2;
        const low = this.#hex4();
        if (!isLowSurrogate(low)) this.#fail("unpaired surrogate escape");
        return String.fromCharCode(unit, low);
      }
      default:
        this.#pos -= 2;
        return this.#fail("invalid escape");
    }
  }

  #hex4(): number {
    const hex = this.#text.slice(this.#pos, this.#pos + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.#fail("invalid \\u escape");
    this.#pos += 4;
    return parseInt(hex, 16);
  }
}
