import type { AttributeSpec } from "@tiptap/pm/model";
import {
  HOST_ARTIFACT_DOCUMENT_MARKS,
  HOST_ARTIFACT_DOCUMENT_NODES,
  type ArtifactDocumentAttributesContract,
} from "@traycer/protocol/persistence/epic/artifact-document-contract";
import { describe, expect, it } from "vitest";
import { artifactDocumentBundle } from "../artifact-document-bundle";

/**
 * The host writes artifact bodies with its own document schema, which this
 * repository cannot import. `artifact-document-contract` is the copy: every
 * node and mark the host declares, each attribute and its default. The host
 * keeps the copy exact with a test beside its schema. These tests keep the
 * editor schema's differences from it in view, so a change on either side
 * shows up in review.
 */
const editorSchema = artifactDocumentBundle.schema;

type Attributes = Readonly<Record<string, AttributeSpec>> | undefined;

function attributeDifferences(
  label: string,
  editor: Attributes,
  host: ArtifactDocumentAttributesContract,
): string[] {
  const differences: string[] = [];
  for (const name of Object.keys(host))
    if (editor === undefined || !Object.hasOwn(editor, name))
      differences.push(`host attribute ${label}.${name}`);
  for (const name of Object.keys(editor ?? {}))
    if (!Object.hasOwn(host, name))
      differences.push(`editor attribute ${label}.${name}`);
  return differences;
}

/**
 * An attribute both declare where an element the app writes can read
 * differently from the host's copy of it. Each writer writes an attribute only
 * when its value is not null, so the app leaves out an attribute whose value
 * is null. Where the editor's default is null and the host's is not, the
 * host's copy carries a value the app's lacks.
 */
function nullOnlyInEditor(
  label: string,
  editor: Attributes,
  host: ArtifactDocumentAttributesContract,
): string[] {
  const found: string[] = [];
  for (const [name, spec] of Object.entries(editor ?? {})) {
    if (!Object.hasOwn(host, name)) continue;
    if ((spec.default ?? null) === null && host[name] !== null)
      found.push(`${label}.${name}`);
  }
  return found;
}

describe("the editor schema against the host's document contract", () => {
  it("differs from the host's nodes, marks and attributes only by this list", () => {
    const differences: string[] = [];
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      if (!Object.hasOwn(editorSchema.nodes, name)) {
        differences.push(`host node ${name}`);
        continue;
      }
      const type = editorSchema.nodes[name];
      if (type.isInline !== contract.inline || type.isAtom !== contract.atom)
        differences.push(`node shape ${name}`);
      differences.push(
        ...attributeDifferences(name, type.spec.attrs, contract.attributes),
      );
    }
    for (const name of Object.keys(editorSchema.nodes))
      if (!Object.hasOwn(HOST_ARTIFACT_DOCUMENT_NODES, name))
        differences.push(`editor node ${name}`);
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      if (!Object.hasOwn(editorSchema.marks, name)) {
        differences.push(`host mark ${name}`);
        continue;
      }
      differences.push(
        ...attributeDifferences(
          name,
          editorSchema.marks[name].spec.attrs,
          attributes,
        ),
      );
    }
    for (const name of Object.keys(editorSchema.marks))
      if (!Object.hasOwn(HOST_ARTIFACT_DOCUMENT_MARKS, name))
        differences.push(`editor mark ${name}`);

    // Each side drops what the other declares and it does not. The editor's
    // binding deletes a host node it cannot build, and removes a host
    // attribute from an element it rewrites. The host removes an editor
    // attribute from an element it rewrites. When either side starts
    // declaring one of these, it leaves this list.
    expect(differences).toEqual([
      "editor attribute orderedList.type",
      "editor attribute tableCell.align",
      "editor attribute tableHeader.align",
      "host attribute uiPreviewBlock.isCompleteHtml",
      "host node mention",
      "editor attribute link.rel",
      "editor attribute link.class",
      "editor attribute link.title",
    ]);
  });

  it("has no attribute the editor defaults to null and the host does not", () => {
    const found: string[] = [];
    for (const [name, contract] of Object.entries(HOST_ARTIFACT_DOCUMENT_NODES))
      if (Object.hasOwn(editorSchema.nodes, name))
        found.push(
          ...nullOnlyInEditor(
            name,
            editorSchema.nodes[name].spec.attrs,
            contract.attributes,
          ),
        );
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    ))
      if (Object.hasOwn(editorSchema.marks, name))
        found.push(
          ...nullOnlyInEditor(
            name,
            editorSchema.marks[name].spec.attrs,
            attributes,
          ),
        );

    expect(found).toEqual([]);
  });
});
