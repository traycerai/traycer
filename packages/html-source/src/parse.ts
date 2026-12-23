import { parseFragment, Parser, TokenizerMode } from "parse5";
import type { HtmlAttribute, SourceRange } from "./types";

/** A fragment must finish in data state before EOF can recover broken syntax. */
export function hasCompleteHtmlTokens(text: string): boolean {
  const parser = Parser.getFragmentParser(null, {});
  parser.tokenizer.write(text, false);
  return parser.tokenizer.state === TokenizerMode.DATA;
}

export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function isHtmlSpace(char: string): boolean {
  return (
    char === " " ||
    char === "\t" ||
    char === "\n" ||
    char === "\r" ||
    char === "\f"
  );
}

/** Use HTML's own attribute decoder, including its ambiguous-ampersand rules. */
export function decodeAttribute(value: string): string {
  if (!/[&\r\0]/.test(value)) return value;
  const fragment = parseFragment(
    `<x a="${value.replaceAll('"', "&quot;")}"></x>`,
  );
  const node = fragment.childNodes[0];
  return node && "tagName" in node ? (node.attrs[0]?.value ?? "") : "";
}

export function decodeText(value: string): string {
  // Text callers pass literal text ranges, never markup. Escaping '<' also
  // keeps an entity candidate from becoming syntax in this decoding fragment.
  const fragment = parseFragment(value.replaceAll("<", "&lt;"));
  return fragment.childNodes
    .flatMap((node) => ("value" in node ? [node.value] : []))
    .join("");
}

export function readAttributes(
  text: string,
  nameEnd: number,
  end: number,
): HtmlAttribute[] {
  const attrs: HtmlAttribute[] = [];
  let cursor = nameEnd;
  while (cursor < end) {
    while (isHtmlSpace(text.charAt(cursor))) cursor++;
    if (
      text[cursor] === ">" ||
      (text[cursor] === "/" && text[cursor + 1] === ">")
    )
      break;
    // A stray solidus between attributes is ignored by the HTML tokenizer.
    if (text[cursor] === "/") {
      cursor++;
      continue;
    }
    const start = cursor;
    // '=' is permitted as the FIRST character of a malformed attribute name.
    cursor++;
    while (
      cursor < end &&
      !isHtmlSpace(text.charAt(cursor)) &&
      !"=/>".includes(text.charAt(cursor))
    )
      cursor++;
    const nameRange = { start, end: cursor };
    const name = asciiLower(text.slice(start, cursor));
    while (isHtmlSpace(text.charAt(cursor))) cursor++;
    let valueRange: SourceRange | null = null;
    let quote: '"' | "'" | null = null;
    if (text[cursor] === "=") {
      cursor++;
      while (isHtmlSpace(text.charAt(cursor))) cursor++;
      if (text[cursor] === '"' || text[cursor] === "'") {
        quote = text[cursor] === '"' ? '"' : "'";
        cursor++;
        const valueStart = cursor;
        const closing = text.indexOf(quote, cursor);
        cursor = closing === -1 || closing > end ? end : closing;
        valueRange = { start: valueStart, end: cursor };
        if (cursor < end) cursor++;
      } else {
        const valueStart = cursor;
        while (
          cursor < end &&
          !isHtmlSpace(text.charAt(cursor)) &&
          text[cursor] !== ">"
        )
          cursor++;
        valueRange = { start: valueStart, end: cursor };
      }
    } else {
      cursor = nameRange.end;
    }
    attrs.push({
      name,
      value: valueRange
        ? decodeAttribute(text.slice(valueRange.start, valueRange.end))
        : "",
      range: { start, end: cursor },
      nameRange,
      valueRange,
      quote,
    });
  }
  return attrs;
}
