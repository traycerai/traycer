import type { ReactNode } from "react";

/**
 * What a name drawn bold for an unread message says to a screen reader, which
 * does not read the weight: ", unread" after the name.
 */
export function UnreadWord(): ReactNode {
  return <span className="sr-only">, unread</span>;
}
