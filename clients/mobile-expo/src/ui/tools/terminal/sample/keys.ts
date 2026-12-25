import { ESC } from "./screen";

const PASTED = `${ESC}[200~`;
const key = new RegExp(
  [
    `${ESC}\\[200~[^]*?${ESC}\\[201~`,
    `${ESC}\\[[<0-9;]*[A-Za-z~]`,
    `${ESC}O[A-Z]`,
    `${ESC}[^]`,
    "[^]",
  ].join("|"),
  "gu",
);

/** Each key in what a terminal sent, in order. A paste is one of them. */
export function keysIn(data: string): readonly string[] {
  return data.match(key) ?? [];
}

/** The words of a paste, or null for any other key. */
export function pastedText(sent: string): string | null {
  return sent.startsWith(PASTED)
    ? sent.slice(PASTED.length, -PASTED.length)
    : null;
}

/** A key as `cat -v` writes it, so an invisible one can be read. */
export function visible(sent: string): string {
  return Array.from(sent, (letter) => {
    const code = letter.charCodeAt(0);
    if (code === 127) return "^?";
    return code < 32 ? `^${String.fromCharCode(code + 64)}` : letter;
  }).join("");
}
