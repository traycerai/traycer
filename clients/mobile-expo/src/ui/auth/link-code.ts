import { parseLinkLoginInput } from "@traycer-clients/shared/auth/link-login";
import { otherDesktop } from "./environment";

export type ReadCode =
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "not-a-code" }
  /** Good, but the desktop app of the other environment made it. */
  | { readonly kind: "other-app" };

/** Reads scanned, typed or pasted text. Only a link says which app made it. */
export function readLinkCode(text: string): ReadCode {
  const code = parseLinkLoginInput(text);
  if (code === null) return { kind: "not-a-code" };
  if (originOf(text) === otherDesktop.origin) return { kind: "other-app" };
  return { kind: "code", code };
}

function originOf(text: string): string | null {
  try {
    return new URL(text.trim()).origin;
  } catch {
    return null;
  }
}
