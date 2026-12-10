import type { JsonContent } from "@traycer/protocol/common/registry";

/**
 * The empty editor document a fresh landing draft starts from.
 *
 * Shared by the persisted draft source and the renderer-local runtime registry
 * without a store cycle.
 */
export const EMPTY_LANDING_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** Compare JSON values without depending on object key order. */
export function sameJsonContent(a: JsonContent, b: JsonContent): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

function canonicalJson(content: JsonContent): string | undefined {
  return JSON.stringify(content, (_key: string, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.entries(value).sort(([left], [right]) => {
        if (left < right) return -1;
        if (left > right) return 1;
        return 0;
      }),
    );
  });
}
