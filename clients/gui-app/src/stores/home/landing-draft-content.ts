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

/** Preserve the editor's serialized-content comparison. */
export function sameJsonContent(a: JsonContent, b: JsonContent): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Compare a local draft with a host copy without depending on object key order. */
export function sameDraftHostContent(a: JsonContent, b: JsonContent): boolean {
  return sameHostJsonValue(a, b);
}

/**
 * Whether a draft written outside the editor is what the editor shows for it.
 * The editor gives every node all of its schema's attributes, so one the draft
 * leaves out comes back holding its default.
 */
export function sameDraftEditorContent(
  draft: JsonContent,
  shown: JsonContent,
): boolean {
  return (
    sameDraftHostContent(draft, shown) ||
    sameDraftHostContent(withoutDefaultAttrs(draft), withoutDefaultAttrs(shown))
  );
}

function withoutDefaultAttrs(node: JsonContent): JsonContent {
  const attrs = Object.entries(node.attrs ?? {}).filter(
    ([name, value]) =>
      value !== null &&
      !(
        node.type === "mention" &&
        name === "mentionSuggestionChar" &&
        value === "@"
      ),
  );
  return {
    ...node,
    attrs: attrs.length === 0 ? undefined : Object.fromEntries(attrs),
    content: node.content?.map(withoutDefaultAttrs),
  };
}

function sameHostJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // JSON sends nonfinite editor numbers as null.
  if (isNonfiniteNumber(a)) {
    return b === null || isNonfiniteNumber(b);
  }
  if (isNonfiniteNumber(b)) return a === null;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && sameHostJsonArray(a, b);
  }
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    !isPlainJsonObject(a) ||
    !isPlainJsonObject(b)
  )
    return false;
  return sameHostJsonObject(a, b);
}

function isNonfiniteNumber(value: unknown): boolean {
  return typeof value === "number" && !Number.isFinite(value);
}

function sameHostJsonArray(
  a: readonly unknown[],
  b: readonly unknown[],
): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (!sameHostJsonValue(a[index] ?? null, b[index] ?? null)) return false;
  }
  return true;
}

function sameHostJsonObject(a: object, b: object): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  let matched = 0;
  for (const key of aKeys) {
    const value: unknown = Reflect.get(a, key);
    // JSON omits undefined object fields on the way to the host.
    if (value === undefined) continue;
    if (!Object.prototype.propertyIsEnumerable.call(b, key)) return false;
    if (!sameHostJsonValue(value, Reflect.get(b, key))) return false;
    matched += 1;
  }
  if (matched === bKeys.length) return true;
  let visible = 0;
  for (const key of bKeys) {
    if (Reflect.get(b, key) !== undefined) visible += 1;
  }
  return matched === visible;
}

function isPlainJsonObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
