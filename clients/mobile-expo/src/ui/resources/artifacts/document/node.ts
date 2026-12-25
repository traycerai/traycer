import {
  formatMentionForArtifactFile,
  formatMentionForDisplayQuery,
} from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import * as Y from "yjs";

/** The editor adds a hash to the name of a mark that may overlap itself. */
const OVERLAPPING = /--[a-zA-Z0-9+/=]{8}$/;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : null;
}

function textNodes(text: Y.XmlText): JsonContent[] {
  const delta: unknown = text.toDelta();
  if (!Array.isArray(delta)) return [];
  return delta.flatMap((entry: unknown): JsonContent[] => {
    const run = record(entry);
    if (typeof run?.insert !== "string") return [];
    const marks = Object.entries(record(run.attributes) ?? {}).map(
      ([name, value]) => ({
        type: name.replace(OVERLAPPING, ""),
        attrs: record(value) ?? {},
      }),
    );
    return [
      {
        type: "text",
        text: run.insert,
        ...(marks.length === 0 ? {} : { marks }),
      },
    ];
  });
}

const elements = new WeakMap<JsonContent, Y.XmlElement>();

export function elementNode(element: Y.XmlElement): JsonContent {
  const node = {
    type: element.nodeName,
    attrs: record(element.getAttributes()) ?? {},
    content: element.toArray().flatMap(childNodes),
  };
  elements.set(node, element);
  return node;
}

function childNodes(child: unknown): JsonContent[] {
  if (child instanceof Y.XmlText) return textNodes(child);
  return child instanceof Y.XmlElement ? [elementNode(child)] : [];
}

const keys = new WeakMap<object, string>();
let nextKey = 0;

function keyOf(subject: object): string {
  const held = keys.get(subject);
  if (held !== undefined) return held;
  const key = String(++nextKey);
  keys.set(subject, key);
  return key;
}

/** The same for a node before and after an edit to it. */
export function nodeKey(node: JsonContent): string {
  return keyOf(elements.get(node) ?? node);
}

/** The key of every node read from this element. */
export function elementKey(element: Y.XmlElement): string {
  return keyOf(element);
}

/** The live element a node was read from, if it came from one. */
export function elementOf(node: JsonContent): Y.XmlElement | null {
  return elements.get(node) ?? null;
}

/**
 * Reads a live document's top-level nodes. A node nothing changed in keeps its
 * object, so a screen draws again only what an edit touched.
 */
export function documentReader(
  fragment: Y.XmlFragment,
): () => readonly JsonContent[] {
  const read = new WeakMap<object, JsonContent>();
  fragment.observeDeep((events) => {
    for (const { target } of events) {
      let at: Y.AbstractType<unknown> | null = target;
      while (at !== null && at.parent !== fragment)
        at = at.parent instanceof Y.AbstractType ? at.parent : null;
      if (at !== null) read.delete(at);
    }
  });
  return () =>
    fragment.toArray().flatMap((child) => {
      if (!(child instanceof Y.XmlElement)) return [];
      const held = read.get(child);
      if (held !== undefined) return [held];
      const node = elementNode(child);
      read.set(child, node);
      return [node];
    });
}

export function attribute(node: JsonContent, name: string): string {
  const value = node.attrs?.[name];
  return typeof value === "string" ? value : "";
}

export function numberAttribute(
  node: JsonContent,
  name: string,
): number | null {
  const value = node.attrs?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The words of a node, with a line for each of its blocks. */
export function nodeText(node: JsonContent): string {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
      return mentionLabel(node);
    case "image":
      return attribute(node, "alt");
    case "mermaidBlock":
      return attribute(node, "code");
    case "uiPreviewBlock":
      return attribute(node, "title");
    default: {
      const children = node.content ?? [];
      const inline = children.some(
        ({ type }) =>
          type === "text" || type === "hardBreak" || type === "mention",
      );
      return children
        .map(nodeText)
        .join(inline ? "" : node.type === "tableRow" ? "\t" : "\n");
    }
  }
}

/** A reference reads as it does in the artifact's file. */
export function mentionLabel(node: JsonContent): string {
  const attrs = node.attrs ?? {};
  try {
    return formatMentionForArtifactFile(attrs);
  } catch {
    return formatMentionForDisplayQuery({
      ...Object.fromEntries(
        Object.entries(attrs).filter(([, value]) => typeof value === "string"),
      ),
      contextType: attribute(node, "contextType"),
    });
  }
}
