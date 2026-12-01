import type { Mark, Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import * as Y from "yjs";
import { isRecord } from "@/lib/editor/prosemirror-json";

type TrackArtifactNode = (element: Y.XmlElement, node: ProseMirrorNode) => void;

/** y-tiptap appends an eight-character hash to overlapping mark names. */
const OVERLAPPING_MARK_SUFFIX = /--[a-zA-Z0-9+/=]{8}$/;

function readMarks(schema: Schema, attributes: unknown): Mark[] {
  if (attributes === undefined) return [];
  if (!isRecord(attributes)) throw new Error("Invalid body text attributes");
  return Object.entries(attributes).map(([name, value]) => {
    // The binding accepts scalar flags for marks such as bold. They supply
    // no named attributes, so let the schema apply defaults or reject them.
    return schema.mark(
      name.replace(OVERLAPPING_MARK_SUFFIX, ""),
      isRecord(value) ? value : undefined,
    );
  });
}

function readText(schema: Schema, text: Y.XmlText): ProseMirrorNode[] {
  const delta: unknown = text.toDelta();
  if (!Array.isArray(delta)) throw new Error("Invalid body text delta");
  return delta.map((operation: unknown) => {
    if (!isRecord(operation) || typeof operation.insert !== "string")
      throw new Error("Invalid body text insertion");
    return schema.text(
      operation.insert,
      readMarks(schema, operation.attributes),
    );
  });
}

function readElement(
  schema: Schema,
  element: Y.XmlElement,
  trackNode: TrackArtifactNode | undefined,
): ProseMirrorNode {
  const content: ProseMirrorNode[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) {
      content.push(readElement(schema, child, trackNode));
      continue;
    }
    if (!(child instanceof Y.XmlText))
      throw new Error("Invalid body element child");

    for (const node of readText(schema, child)) content.push(node);
  }
  // ProseMirror joins compatible adjacent text as it builds the fragment.
  // Reading that run does not need the binding's Yjs-side normalization.
  const node = schema.node(element.nodeName, element.getAttributes(), content);
  trackNode?.(element, node);
  return node;
}

/**
 * Decode a persisted body without changing its Yjs nodes or deleting content
 * the schema cannot read. Replay can also record the element bindings.
 */
export function readArtifactDocument(
  fragment: Y.XmlFragment,
  schema: Schema,
  trackNode: TrackArtifactNode | undefined,
): ProseMirrorNode {
  const nodes = fragment.toArray().map((element) => {
    if (!(element instanceof Y.XmlElement))
      throw new Error("Invalid body root child");
    return readElement(schema, element, trackNode);
  });
  return nodes.length === 0
    ? schema.topNodeType.create()
    : schema.topNodeType.createChecked(null, nodes);
}
