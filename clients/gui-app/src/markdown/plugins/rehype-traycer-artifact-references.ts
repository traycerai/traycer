import type { Element, Root, Text } from "hast";
import { SKIP, visit } from "unist-util-visit";
import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";
import { classifyHref } from "../links/classify-href";
import type { TrailingArtifactPathKind } from "../unfinished-artifact-tail";
import { extractTextContent } from "./hast-utils";
import { TRAYCER_ARTIFACT_PATH_TAG } from "./const";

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
    markTrailingArtifactReference(tree, trailingOrigins);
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
 * Stamps `data-trailing-path` on the single `<traycer-artifact-path>` sitting
 * at the very end of the block (allowing a bare trailing `.` sibling that may
 * still grow into a file extension while streaming). Every earlier reference in
 * the block is already terminated and never subscribes to streaming tail state.
 */
function markTrailingArtifactReference(
  parent: Root | Element,
  trailingOrigins: WeakMap<Element, TrailingArtifactPathKind>,
): void {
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
          previous.properties["data-trailing-path"] = "bare";
        }
      }
      return;
    }
    if (child.type !== "element") return;
    if (child.tagName === TRAYCER_ARTIFACT_PATH_TAG) {
      const kind = trailingOrigins.get(child);
      if (kind !== undefined) {
        child.properties["data-trailing-path"] = kind;
      }
      return;
    }
    markTrailingArtifactReference(child, trailingOrigins);
    return;
  }
}
