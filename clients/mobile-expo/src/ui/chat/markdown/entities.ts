import { decodeNamedCharacterReference } from "decode-named-character-reference";

const REFERENCE = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,31}));/gi;

function codePoint(value: number): string {
  return value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)
    ? "\uFFFD"
    : String.fromCodePoint(value);
}

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    REFERENCE,
    (raw: string, decimal: string, hex: string, name: string) => {
      if (decimal) return codePoint(Number.parseInt(decimal, 10));
      if (hex) return codePoint(Number.parseInt(hex, 16));
      return decodeNamedCharacterReference(name) || raw;
    },
  );
}
