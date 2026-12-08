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
import { ARTIFACT_IMAGE_PASTE_ID_ATTR } from "@/editor-core/nodes/image/artifact-image-node";

/**
 * Replay reads persisted bodies, compares them and writes the decoded document
 * back. Each body must therefore decode as the host wrote it. An element the
 * schema cannot build fails the read. An attribute the schema does not declare
 * is dropped from the decoded node, and is then removed from the element when
 * the node is written back.
 *
 * So the replay schema is the editor schema plus everything the host contract
 * lists that the editor schema lacks:
 * - nodes the host writes and the editor has no node for (none today: the
 *   editor declares the host's `mention` from the contract);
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
 * The schema replay reads and writes back persisted bodies with. See
 * `readReplayBody` for how it treats an element this schema does not declare.
 */
export const artifactReplaySchema = new Schema({
  topNode: artifactDocumentBundle.schema.spec.topNode,
  nodes: replayNodes(),
  marks: replayMarks(),
});

/**
 * Attributes a proof does not count although the host lists them. They mark
 * a write this app has not finished (an image whose bytes are still owed) and
 * are removed when it finishes, so they are never part of what a successor
 * must hold, and a computer on a host that does not keep them yet would
 * otherwise never seed a body that proves equal while one is pending.
 */
const TRANSIENT_NODE_ATTRIBUTES: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([["image", new Set([ARTIFACT_IMAGE_PASTE_ID_ATTR])]]);

/**
 * `declared` without the attributes the host contract does not list, and
 * without `transient` ones.
 */
function hostKept(
  declared: Readonly<Record<string, AttributeSpec>> | undefined,
  host: ArtifactDocumentAttributesContract | undefined,
  transient: ReadonlySet<string> | undefined,
): Record<string, AttributeSpec> | undefined {
  if (declared === undefined || host === undefined) return declared;
  const kept = Object.entries(declared).filter(
    ([name]) => Object.hasOwn(host, name) && transient?.has(name) !== true,
  );
  return kept.length === Object.keys(declared).length
    ? declared
    : Object.fromEntries(kept);
}

/**
 * The schema the proofs compare bodies with: replay's nodes and marks, each
 * with only the attributes the host contract lists.
 *
 * A proof decides whether a seed already holds a body, so that the body can
 * be released. It must count what a successor keeps and nothing else. Every
 * successor seeds from the host's rich document: a computer from its local
 * copy, the pool from a revision's `document`. The host reads that document
 * with its own schema, which declares exactly what the contract lists. So
 * the host drops an attribute only this app's editor declares (a table
 * cell's `align`, an ordered list's `type`, a link's `rel`, `class` and
 * `title`) the first time it folds an edit into its copy, and no seed after
 * a stop carries it. Counted, such an attribute makes every later seed
 * differ from a body holding it, and the body is held for a proof that never
 * comes. Not counted, a release loses nothing a successor would keep.
 *
 * What the host's file cannot carry (a column width, a link target, a
 * wireframe title, a comment anchor) is still counted. The host keeps those
 * in its copy and serves them again after a stop, so a seed without one is
 * missing something the person did.
 *
 * Placement and write-back keep `artifactReplaySchema`, so a window keeps
 * every attribute it shows until the host's copy replaces the body. A node
 * or mark the contract does not list keeps all its attributes here; there
 * is none today, and the contract test in `artifact-replay-schema.test.ts`
 * names any that appears.
 */
export const artifactProofSchema = new Schema({
  topNode: artifactDocumentBundle.schema.spec.topNode,
  nodes: proofNodes(),
  marks: proofMarks(),
});

function proofNodes() {
  let nodes = artifactReplaySchema.spec.nodes;
  artifactReplaySchema.spec.nodes.forEach((name, spec) => {
    const attrs = hostKept(
      spec.attrs,
      Object.hasOwn(HOST_ARTIFACT_DOCUMENT_NODES, name)
        ? HOST_ARTIFACT_DOCUMENT_NODES[name].attributes
        : undefined,
      TRANSIENT_NODE_ATTRIBUTES.get(name),
    );
    if (attrs !== spec.attrs) nodes = nodes.update(name, { ...spec, attrs });
  });
  return nodes;
}

function proofMarks() {
  let marks = artifactReplaySchema.spec.marks;
  artifactReplaySchema.spec.marks.forEach((name, spec) => {
    const attrs = hostKept(
      spec.attrs,
      Object.hasOwn(HOST_ARTIFACT_DOCUMENT_MARKS, name)
        ? HOST_ARTIFACT_DOCUMENT_MARKS[name]
        : undefined,
      undefined,
    );
    if (attrs !== spec.attrs) marks = marks.update(name, { ...spec, attrs });
  });
  return marks;
}
