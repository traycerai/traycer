import { replaceEqualDeep } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";

/**
 * The empty editor document a fresh landing draft starts from.
 *
 * Lives in a dependency-free leaf so both the persisted draft source and the
 * renderer-local runtime registry can seed a document without a store cycle.
 */
export const EMPTY_LANDING_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** Compare JSON values structurally while preserving array order. */
export function sameJsonContent(a: JsonContent, b: JsonContent): boolean {
  return a === b || replaceEqualDeep(a, b) === a;
}
