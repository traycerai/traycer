import { mergeAttributes, Node, type Attribute } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  formatMentionForArtifactFile,
  formatMentionForDisplayQuery,
} from "@traycer/protocol/common/json-content-serializer";
import {
  HOST_ARTIFACT_DOCUMENT_NODES,
  type ArtifactDocumentAttributeDefault,
} from "@traycer/protocol/persistence/epic/artifact-document-contract";

const REFERENCE_NODE_NAME = "mention";
const REFERENCE_CONTRACT = HOST_ARTIFACT_DOCUMENT_NODES[REFERENCE_NODE_NAME];

const REFERENCE_HTML_TAG = `span[data-type="${REFERENCE_NODE_NAME}"][data-context-type]`;

function dataAttributeName(attribute: string): string {
  return `data-${attribute.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`;
}

function referenceAttribute(
  name: string,
  hostDefault: ArtifactDocumentAttributeDefault,
): Partial<Attribute> {
  const htmlName = dataAttributeName(name);
  return {
    default: hostDefault,
    parseHTML: (element) => element.getAttribute(htmlName) ?? hostDefault,
    renderHTML: (attrs) => {
      const value: unknown = attrs[name];
      return typeof value === "string" ? { [htmlName]: value } : {};
    },
  };
}

function stringAttrs(attrs: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(attrs).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * The text a reference shows and exports: what the computer writes for it in
 * the artifact's file (`formatMentionForArtifactFile`). Where that rendering
 * refuses - an artifact reference with no resolved path, which the computer
 * never stores in a body - the protocol's display form stands in, which for
 * those kinds is the reference as the agent wrote it.
 */
export function artifactReferenceText(attrs: Record<string, unknown>): string {
  try {
    return formatMentionForArtifactFile(attrs);
  } catch {
    const contextType = attrs.contextType;
    return formatMentionForDisplayQuery({
      ...stringAttrs(attrs),
      contextType: typeof contextType === "string" ? contextType : "",
    });
  }
}

function nodeText(node: ProseMirrorNode): string {
  return artifactReferenceText(node.attrs);
}

/**
 * A reference the computer wrote into the body (an agent's raw
 * `execution:`/`workflow:`/`epic:` reference), declared from the host's
 * document contract - its shape and every attribute with the host's default -
 * so the collaboration binding builds it instead of deleting it, and keeps
 * every attribute when it rewrites the element. It renders as its plain text:
 * no chip, no styling. Nothing in the app inserts one; it arrives from the
 * computer, or from a paste of one copied out of a document.
 */
export const ArtifactReferenceNode = Node.create({
  name: REFERENCE_NODE_NAME,
  inline: REFERENCE_CONTRACT.inline,
  group: "inline",
  atom: REFERENCE_CONTRACT.atom,

  addAttributes() {
    return Object.fromEntries(
      Object.entries(REFERENCE_CONTRACT.attributes).map(
        ([name, hostDefault]) => [name, referenceAttribute(name, hostDefault)],
      ),
    );
  },

  extendNodeSchema(extension) {
    return extension.name === REFERENCE_NODE_NAME ? { leafText: nodeText } : {};
  },

  parseHTML() {
    return [{ tag: REFERENCE_HTML_TAG }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes({ "data-type": REFERENCE_NODE_NAME }, HTMLAttributes),
      nodeText(node),
    ];
  },

  renderText({ node }) {
    return nodeText(node);
  },

  renderMarkdown: (node): string => artifactReferenceText(node.attrs ?? {}),
});
