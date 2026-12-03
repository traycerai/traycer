import type { Mark, Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import * as Y from "yjs";
import { isRecord } from "@/lib/editor/prosemirror-json";

type TrackArtifactNode = (element: Y.XmlElement, node: ProseMirrorNode) => void;

export interface ReadArtifactDocumentOptions {
  /** Called with each decoded element, so replay can record its binding. */
  readonly trackNode: TrackArtifactNode | undefined;
  /**
   * Element names this read leaves out of the decoded document instead of
   * failing on them. Leaving an element out changes only the decoded copy;
   * the Yjs element stays in the body.
   */
  readonly omitElements: ReadonlySet<string>;
}

/**
 * A body element or mark that the reading schema does not declare. For
 * replay, that means a host-only node the host contract does not list, or one
 * the replay schema could not declare from it.
 */
class UndeclaredArtifactContentError extends Error {
  constructor(kind: "node" | "mark", name: string) {
    super(`The body ${kind} "${name}" is not declared`);
  }
}

/** y-tiptap appends an eight-character hash to overlapping mark names. */
const OVERLAPPING_MARK_SUFFIX = /--[a-zA-Z0-9+/=]{8}$/;

function readMarks(schema: Schema, attributes: unknown): Mark[] {
  if (attributes === undefined) return [];
  if (!isRecord(attributes)) throw new Error("Invalid body text attributes");
  return Object.entries(attributes).map(([name, value]) => {
    const markName = name.replace(OVERLAPPING_MARK_SUFFIX, "");
    if (!Object.hasOwn(schema.marks, markName))
      throw new UndeclaredArtifactContentError("mark", markName);
    // The binding accepts scalar flags for marks such as bold. They supply
    // no named attributes, so let the schema apply defaults or reject them.
    return schema.mark(markName, isRecord(value) ? value : undefined);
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
  options: ReadArtifactDocumentOptions,
): ProseMirrorNode {
  const content: ProseMirrorNode[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (options.omitElements.has(child.nodeName)) continue;
      content.push(readElement(schema, child, options));
      continue;
    }
    if (!(child instanceof Y.XmlText))
      throw new Error("Invalid body element child");

    for (const node of readText(schema, child)) content.push(node);
  }
  if (!Object.hasOwn(schema.nodes, element.nodeName))
    throw new UndeclaredArtifactContentError("node", element.nodeName);
  // ProseMirror joins compatible adjacent text as it builds the fragment.
  // Reading that run does not need the binding's Yjs-side normalization.
  const node = schema.node(element.nodeName, element.getAttributes(), content);
  options.trackNode?.(element, node);
  return node;
}

/** One top-level block of a body, as {@link readArtifactDocument} reads it. */
export function readArtifactElement(
  element: Y.XmlElement | Y.XmlText | Y.XmlHook,
  schema: Schema,
): ProseMirrorNode {
  if (!(element instanceof Y.XmlElement))
    throw new Error("Invalid body root child");
  return readElement(schema, element, {
    trackNode: undefined,
    omitElements: new Set(),
  });
}

/**
 * The first node or mark under `parent` that `schema` does not declare, named
 * for a person to read (`node "<name>"` or `mark "<name>"`), or null. These
 * are what {@link readArtifactDocument} refuses by name.
 */
export function undeclaredArtifactContent(
  parent: Y.XmlFragment | Y.XmlElement,
  schema: Schema,
): string | null {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (!Object.hasOwn(schema.nodes, child.nodeName))
        return `node "${child.nodeName}"`;
      const nested = undeclaredArtifactContent(child, schema);
      if (nested !== null) return nested;
      continue;
    }
    if (!(child instanceof Y.XmlText)) continue;
    const delta: unknown = child.toDelta();
    if (!Array.isArray(delta)) continue;
    for (const operation of delta) {
      if (!isRecord(operation) || !isRecord(operation.attributes)) continue;
      for (const name of Object.keys(operation.attributes)) {
        const markName = name.replace(OVERLAPPING_MARK_SUFFIX, "");
        if (!Object.hasOwn(schema.marks, markName)) return `mark "${markName}"`;
      }
    }
  }
  return null;
}

/**
 * Decode a persisted body without changing its Yjs nodes or deleting content
 * the schema cannot read. Replay can also record the element bindings. A node
 * or mark the schema does not declare is refused by name.
 */
export function readArtifactDocument(
  fragment: Y.XmlFragment,
  schema: Schema,
  options: ReadArtifactDocumentOptions,
): ProseMirrorNode {
  const nodes = fragment.toArray().flatMap((element) => {
    if (!(element instanceof Y.XmlElement))
      throw new Error("Invalid body root child");
    if (options.omitElements.has(element.nodeName)) return [];
    return [readElement(schema, element, options)];
  });
  return nodes.length === 0
    ? schema.topNodeType.create()
    : schema.topNodeType.createChecked(null, nodes);
}
