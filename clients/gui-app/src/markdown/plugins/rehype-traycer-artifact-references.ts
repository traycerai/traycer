import type { Element, Root, Text } from "hast";
import { SKIP, visit } from "unist-util-visit";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import { classifyHref } from "../links/classify-href";
import { extractTextContent } from "./hast-utils";
import { TRAYCER_ARTIFACT_PATH_TAG } from "./const";

export type TrailingArtifactPathKind = "bare" | "code";

const STRUCTURAL_WHITESPACE_PARENTS: ReadonlySet<string> = new Set([
  "blockquote",
  "details",
  "div",
  "ol",
  "section",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
  "ul",
]);

/** Claim whole artifact paths before the UUID pass can chip their task id. */
export function rehypeTraycerArtifactReferences() {
  return (tree: Root) => {
    const trailingOrigins = new WeakMap<Element, TrailingArtifactPathKind>();
    visit(tree, (node, index, parent) => {
      if (node.type === "element") {
        if (node.tagName === "pre" || node.tagName.startsWith("traycer-")) {
          return SKIP;
        }
        if (node.tagName === "a" || node.tagName === "code") {
          claimElementArtifactReference(node, trailingOrigins);
          return SKIP;
        }
      }
      if (node.type !== "text" || parent === undefined || index === undefined)
        return;
      const parts = splitArtifactPaths(node.value, trailingOrigins);
      if (parts === null) return;
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
    const trailing = findTrailingArtifactReference(tree, trailingOrigins);
    if (trailing !== null) {
      trailing.element.properties["data-trailing-path"] = trailing.kind;
      trailing.element.properties["data-trailing-block"] =
        trailingBlockSignature(tree);
    }
  };
}

function claimElementArtifactReference(
  node: Element,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): void {
  const originTag = node.tagName;
  const raw =
    originTag === "a"
      ? node.properties.href
      : extractTextContent(node.children);
  if (typeof raw !== "string") return;
  const reference = artifactReference(raw, extractTextContent(node.children));
  if (reference === null) return;
  node.tagName = reference.tagName;
  node.properties = reference.properties;
  node.children = reference.children;
  if (originTag === "code") {
    trailingOrigins.set(node, "code");
  }
}

function artifactReference(raw: string, label: string): Element | null {
  if (!raw.includes("artifacts")) return null;
  const link = classifyHref(raw);
  if (link.kind !== "file" || artifactEpicIdFromLinkPath(link.path) === null)
    return null;
  return {
    type: "element",
    tagName: TRAYCER_ARTIFACT_PATH_TAG,
    properties: {
      "data-artifact-path": link.path,
      "data-line": link.line,
      "data-col": link.col,
    },
    children: [{ type: "text", value: label }],
  };
}

function splitArtifactPaths(
  value: string,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): Array<Text | Element> | null {
  const parts: Array<Text | Element> = [];
  let cursor = 0;
  // Bare prose paths cannot contain whitespace; links and inline code above
  // preserve spaces. Leave sentence punctuation outside the reference.
  for (const match of value.matchAll(/[^\s<>"'`]+/gu)) {
    const token = match[0];
    const raw = token.replace(/^[([{]+/u, "").replace(/[.,;!?)\]}]+$/u, "");
    const reference = artifactReference(raw, raw);
    if (reference === null) continue;
    trailingOrigins.set(reference, "bare");
    const start = match.index + token.indexOf(raw);
    if (start > cursor)
      parts.push({ type: "text", value: value.slice(cursor, start) });
    parts.push(reference);
    cursor = start + raw.length;
  }
  if (parts.length === 0) return null;
  if (cursor < value.length)
    parts.push({ type: "text", value: value.slice(cursor) });

  return parts;
}

/**
 * Finds the single `<traycer-artifact-path>` sitting at the deepest trailing
 * leaf of the block (with only closing table/list/paragraph structure, or a
 * lone trailing `.` that may still grow into a file extension while streaming,
 * after it). Every earlier reference in the block is already terminated.
 */
function findTrailingArtifactReference(
  parent: Root | Element,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): {
  readonly element: Element;
  readonly kind: TrailingArtifactPathKind;
} | null {
  const ignoresInterTagWhitespace =
    parent.type === "root" || STRUCTURAL_WHITESPACE_PARENTS.has(parent.tagName);
  for (let index = parent.children.length - 1; index >= 0; index -= 1) {
    const child = parent.children[index];
    if (child.type === "comment") continue;
    if (child.type === "text") {
      if (child.value.length === 0) continue;
      if (ignoresInterTagWhitespace && /^\s+$/u.test(child.value)) continue;
      if (/^\.+$/u.test(child.value) && index > 0) {
        const previous = parent.children[index - 1];
        if (
          previous.type === "element" &&
          previous.tagName === TRAYCER_ARTIFACT_PATH_TAG &&
          trailingOrigins.get(previous) === "bare"
        ) {
          return { element: previous, kind: "bare" };
        }
      }
      return null;
    }
    if (child.type !== "element") return null;
    if (child.tagName === TRAYCER_ARTIFACT_PATH_TAG) {
      const kind = trailingOrigins.get(child);
      return kind === undefined ? null : { element: child, kind };
    }
    return findTrailingArtifactReference(child, trailingOrigins);
  }
  return null;
}

function trailingBlockSignature(tree: Root): string {
  const elements = tree.children.filter(
    (child): child is Element => child.type === "element",
  );
  const rootTags = elements.map((child) => child.tagName).join(",");
  const input = `${rootTags}:${extractTextContent(elements)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
