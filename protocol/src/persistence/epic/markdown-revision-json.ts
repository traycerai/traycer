import { addMarkdownStringUnits } from "./markdown-revision-limits";
import {
  isJsonValue,
  type JsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";

export type WriteText = (text: string) => void;

/** Keep a trailing high surrogate until the next piece. A pair must reach
 * JSON.stringify together. A lone surrogate at EOF requires a JSON escape. */
export function escapedText(write: WriteText) {
  let high = "";
  let units = 0;
  const append = (text: string) => {
    units = addMarkdownStringUnits(units, text.length);
    for (let i = 0; i < text.length; i += 16384) {
      const part = high + text.slice(i, i + 16384);
      const last = part.charCodeAt(part.length - 1);
      high = last >= 0xd800 && last <= 0xdbff ? part.slice(-1) : "";
      write(JSON.stringify(high ? part.slice(0, -1) : part).slice(1, -1));
    }
  };
  return {
    append,
    finish() {
      if (high) write(JSON.stringify(high).slice(1, -1));
      high = "";
    },
  };
}

// JSON.stringify enumerates array indices before the sorted string keys.
function keyOrder(left: string, right: string): number {
  const index = (key: string) => {
    const n = Number(key);
    return n >= 0 && n < 4294967295 && Number.isInteger(n) && String(n) === key
      ? n
      : Infinity;
  };
  return (
    index(left) - index(right) || (left < right ? -1 : left > right ? 1 : 0)
  );
}

export function writeJson(
  value: JsonValue,
  write: WriteText,
  run: { node: object; chunks: Iterable<string> } | null,
): void {
  if (typeof value === "string") {
    if (value.length <= 16384) write(JSON.stringify(value));
    else {
      const escaped = escapedText(write);
      write('"');
      escaped.append(value);
      escaped.finish();
      write('"');
    }
  } else if (value === null || typeof value !== "object") {
    write(JSON.stringify(value));
  } else if (Array.isArray(value)) {
    write("[");
    for (let i = 0; i < value.length; i++) {
      if (i) write(",");
      writeJson(value[i], write, run);
    }
    write("]");
  } else {
    write("{");
    let comma = false;
    for (const key of Object.keys(value).sort(keyOrder)) {
      if (comma) write(",");
      comma = true;
      writeJson(key, write, null);
      write(":");
      if (run && value === run.node && key === "text") {
        const escaped = escapedText(write);
        write('"');
        for (const part of run.chunks) escaped.append(part);
        escaped.finish();
        write('"');
      } else writeJson(value[key], write, run);
    }
    write("}");
  }
}

/** Schema parsing may drop a node field, a mark or a key such as __proto__. */
export function preserved(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (
    !before ||
    !after ||
    typeof before !== "object" ||
    typeof after !== "object"
  )
    return false;
  if (Array.isArray(before) !== Array.isArray(after)) return false;
  const keys = Object.keys(before);
  return (
    keys.length === Object.keys(after).length &&
    keys.every(
      (key) =>
        Object.hasOwn(after, key) &&
        preserved(Reflect.get(before, key), Reflect.get(after, key)),
    )
  );
}

/** Coalesce punctuation and small fields before passing them across an I/O boundary. */
export function utf8Writer(send: (bytes: Uint8Array) => void) {
  const encoder = new TextEncoder();
  let text = "";
  function flush() {
    if (text.length) send(encoder.encode(text));
    text = "";
  }
  function write(part: string) {
    text += part;
    if (text.length >= 32768) flush();
  }
  return { write, flush };
}

function* decodeUtf8(input: Iterable<Uint8Array>) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const bytes of input) {
    for (let start = 0; start < bytes.length; start += 65536)
      yield decoder.decode(bytes.subarray(start, start + 65536), {
        stream: true,
      });
  }
  yield decoder.decode();
}

/** A cursor over compact canonical JSON. Only a selected block or metadata
 * field is materialized. The rendering can go straight to a text consumer. */
export function jsonReader(input: Iterable<Uint8Array>) {
  const chunks = decodeUtf8(input);
  let text = "";
  let at = 0;
  let ordered = true;
  let capture: WriteText | undefined;
  let start = 0;
  function documentBytes(accept: WriteText | undefined) {
    if (capture) capture(text.slice(start, at));
    start = at;
    capture = accept;
  }

  function peek(): string {
    while (at === text.length) {
      if (capture) capture(text.slice(start));
      start = 0;
      const next = chunks.next();
      if (next.done) return "";
      text = next.value;
      at = 0;
    }
    return text[at];
  }

  function take(expected: string) {
    for (const char of expected) {
      if (peek() !== char) throw new SyntaxError("Invalid canonical JSON");
      at++;
    }
  }

  // Parse complete escapes in bulk. Only an incomplete escape needs another
  // window. JSON.parse also rejects unescaped controls in a string.
  const run = /(?:[^"\\]|\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt]))*/y;
  function stringTo(append: WriteText) {
    take('"');
    let high = false;
    let units = 0;
    while (peek() !== '"') {
      run.lastIndex = at;
      let raw = run.exec(text)?.[0] ?? "";
      if (raw.length) at += raw.length;
      else {
        take("\\");
        const length = peek() === "u" ? 5 : 1;
        raw = "\\";
        for (let i = 0; i < length; i++) {
          const digit = peek();
          if (!digit) throw new SyntaxError("Incomplete JSON escape");
          raw += digit;
          at++;
        }
      }
      const encoded = '"' + raw + '"';
      const decoded: unknown = JSON.parse(encoded);
      if (
        typeof decoded !== "string" ||
        JSON.stringify(decoded) !== encoded ||
        (high && (decoded.charCodeAt(0) & 0xfc00) === 0xdc00)
      )
        throw new SyntaxError("Noncanonical JSON string");
      high = (decoded.charCodeAt(decoded.length - 1) & 0xfc00) === 0xd800;
      units = addMarkdownStringUnits(units, decoded.length);
      append(decoded);
    }
    at++;
  }

  function stringValue() {
    let result = "";
    stringTo((part) => {
      result += part;
    });
    return result;
  }

  function arrayTo(append: (entry: JsonValue) => void, inspectNodes: boolean) {
    take("[");
    if (peek() !== "]") {
      for (;;) {
        append(value(inspectNodes));
        if (peek() !== ",") break;
        at++;
      }
    }
    take("]");
  }

  function value(inspectNode: boolean): JsonValue {
    switch (peek()) {
      case '"':
        return stringValue();
      case "{": {
        at++;
        const obj: Record<string, JsonValue> = {};
        let previous: string | undefined;
        if (peek() !== "}") {
          for (;;) {
            const key = stringValue();
            if (previous !== undefined && keyOrder(previous, key) >= 0)
              ordered = false;
            previous = key;
            take(":");
            // An image inventory consumes no text. Validate every escape and
            // decoded length, and leave attrs and marks untouched.
            let child: JsonValue;
            if (inspectNode && key === "text" && peek() === '"') {
              stringTo(() => undefined);
              child = "";
            } else if (inspectNode && key === "content" && peek() === "[") {
              const children: JsonValue[] = [];
              arrayTo((entry) => children.push(entry), true);
              child = children;
            } else child = value(false);
            Object.defineProperty(obj, key, {
              value: child,
              enumerable: true,
              writable: true,
              configurable: true,
            });
            if (peek() !== ",") break;
            at++;
          }
        }
        take("}");
        return obj;
      }
      case "[": {
        const array: JsonValue[] = [];
        arrayTo((entry) => array.push(entry), false);
        return array;
      }
      default: {
        let raw = "";
        while (/[0-9a-zE.+-]/u.test(peek())) {
          raw += peek();
          at++;
          // JSON.stringify of any finite Number is shorter than 32 characters.
          if (raw.length > 32) throw new SyntaxError("Invalid JSON scalar");
        }
        const scalar: unknown = JSON.parse(raw);
        if (!isJsonValue(scalar) || JSON.stringify(scalar) !== raw)
          throw new SyntaxError("Noncanonical JSON scalar");
        return scalar;
      }
    }
  }
  return {
    take,
    value: () => value(false),
    arrayTo,
    documentBytes,
    stringTo,
    ordered: () => ordered,
    end: () => peek() === "",
    close: () => chunks.return(undefined),
  };
}
