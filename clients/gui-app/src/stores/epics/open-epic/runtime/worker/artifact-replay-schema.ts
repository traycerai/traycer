import {
  Schema,
  type AttributeSpec,
  type MarkSpec,
  type NodeSpec,
} from "@tiptap/pm/model";
import {
  HOST_ARTIFACT_DOCUMENT_MARKS,
  HOST_ARTIFACT_DOCUMENT_NODES,
  type ArtifactDocumentAttributesContract,
  type ArtifactDocumentNodeContract,
} from "@traycer/protocol/persistence/epic/artifact-document-contract";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";

/**
 * Replay reads persisted bodies, compares them and writes the decoded document
 * back. Each body must therefore decode as the host wrote it. An element the
 * schema cannot build fails the read. An attribute the schema does not declare
 * is dropped from the decoded node, and is then removed from the element when
 * the node is written back.
 *
 * So the replay schema is the editor schema plus everything the host contract
 * lists that the editor schema lacks:
 * - nodes the host writes and the editor has no node for, such as `mention`;
 * - host attributes on nodes and marks the editor declares without them.
 *
 * An added attribute takes the host's default from the contract. The host
 * writes every attribute whose value is not null, so a block the host built
 * carries `uiPreviewBlock.isCompleteHtml: true` explicitly. The same block
 * made in this app lacks the attribute, because the editor never writes it.
 * Both must read as `true` for a proof to find the host's copy equal to the
 * app's. Where both schemas declare an attribute, the editor's declaration is
 * kept. The editor and export keep the editor schema, so nothing here changes
 * what a person sees or what an exported file contains.
 *
 * A host-only node is declared here only when it is an atom. A host node
 * that holds content has a content model the contract does not describe, so
 * it is left undeclared and a body holding it is refused, like any other
 * undeclared element. The replay schema tests fail until someone writes a
 * declaration for it.
 */
function hostDefaults(
  declared: Readonly<Record<string, AttributeSpec>> | undefined,
  host: ArtifactDocumentAttributesContract,
): Record<string, AttributeSpec> {
  const added: Record<string, AttributeSpec> = {};
  for (const [name, hostDefault] of Object.entries(host)) {
    if (declared === undefined || !Object.hasOwn(declared, name))
      added[name] = { default: hostDefault };
  }
  return added;
}

function hostOnlyNodeSpec(
  contract: ArtifactDocumentNodeContract,
): NodeSpec | null {
  if (!contract.atom) return null;
  const attrs = hostDefaults(undefined, contract.attributes);
  return contract.inline
    ? { inline: true, group: "inline", atom: true, attrs }
    : { group: "block", atom: true, attrs };
}

function replayNodes() {
  let nodes = artifactDocumentBundle.schema.spec.nodes;
  for (const [name, contract] of Object.entries(HOST_ARTIFACT_DOCUMENT_NODES)) {
    const spec: NodeSpec | undefined = nodes.get(name);
    if (spec === undefined) {
      const hostOnly = hostOnlyNodeSpec(contract);
      if (hostOnly !== null) nodes = nodes.addToEnd(name, hostOnly);
      continue;
    }
    const added = hostDefaults(spec.attrs, contract.attributes);
    if (Object.keys(added).length > 0)
      nodes = nodes.update(name, {
        ...spec,
        attrs: { ...spec.attrs, ...added },
      });
  }
  return nodes;
}

function replayMarks() {
  let marks = artifactDocumentBundle.schema.spec.marks;
  for (const [name, attributes] of Object.entries(
    HOST_ARTIFACT_DOCUMENT_MARKS,
  )) {
    const spec: MarkSpec | undefined = marks.get(name);
    if (spec === undefined) {
      marks = marks.addToEnd(name, {
        attrs: hostDefaults(undefined, attributes),
      });
      continue;
    }
    const added = hostDefaults(spec.attrs, attributes);
    if (Object.keys(added).length > 0)
      marks = marks.update(name, {
        ...spec,
        attrs: { ...spec.attrs, ...added },
      });
  }
  return marks;
}

/**
 * The schema replay and its proofs read, compare and write back persisted
 * bodies with. See `readReplayBody` for how it treats an element this schema
 * does not declare.
 */
export const artifactReplaySchema = new Schema({
  topNode: artifactDocumentBundle.schema.spec.topNode,
  nodes: replayNodes(),
  marks: replayMarks(),
});
