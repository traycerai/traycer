import type { AttributeSpec, NodeType, Schema } from "@tiptap/pm/model";
import {
  HOST_ARTIFACT_DOCUMENT_MARKS,
  HOST_ARTIFACT_DOCUMENT_NODES,
  type ArtifactDocumentNodeContract,
} from "@traycer/protocol/persistence/epic/artifact-document-contract";
import { describe, expect, it } from "vitest";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { artifactReplaySchema } from "../artifact-replay-schema";

const editorSchema = artifactDocumentBundle.schema;

function nodeAttributes(schema: Schema, name: string): string[] {
  return Object.keys(schema.nodes[name]?.spec.attrs ?? {});
}

function markAttributes(schema: Schema, name: string): string[] {
  return Object.keys(schema.marks[name]?.spec.attrs ?? {});
}

function attributeDefaults(
  attrs: Readonly<Record<string, AttributeSpec>> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attrs ?? {}).map(([name, spec]) => [name, spec.default]),
  );
}

function replayNode(name: string): NodeType | undefined {
  return Object.hasOwn(artifactReplaySchema.nodes, name)
    ? artifactReplaySchema.nodes[name]
    : undefined;
}

function hostNode(name: string): ArtifactDocumentNodeContract | undefined {
  return Object.hasOwn(HOST_ARTIFACT_DOCUMENT_NODES, name)
    ? HOST_ARTIFACT_DOCUMENT_NODES[name]
    : undefined;
}

describe("artifactReplaySchema", () => {
  it("declares every node, mark and attribute the host contract lists", () => {
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      expect(
        Object.hasOwn(artifactReplaySchema.nodes, name),
        `host node "${name}" needs a replay declaration`,
      ).toBe(true);
      const type = replayNode(name);
      expect({ name, inline: type?.isInline, atom: type?.isAtom }).toEqual({
        name,
        inline: contract.inline,
        atom: contract.atom,
      });
      expect(nodeAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(Object.keys(contract.attributes)),
      );
    }
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      expect(
        Object.hasOwn(artifactReplaySchema.marks, name),
        `host mark "${name}" needs a replay declaration`,
      ).toBe(true);
      expect(markAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(Object.keys(attributes)),
      );
    }
  });

  // An element the host wrote carries every attribute whose value is not
  // null; one the app wrote lacks each attribute the editor does not declare.
  // A proof decodes both with this schema, so a missing attribute must read
  // as the host's default or the two copies of one block differ.
  it("gives each attribute it adds the host's default", () => {
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      const editor = editorSchema.nodes[name]?.spec.attrs ?? {};
      const replay = attributeDefaults(replayNode(name)?.spec.attrs);
      for (const [attribute, hostDefault] of Object.entries(
        contract.attributes,
      ))
        if (!Object.hasOwn(editor, attribute))
          expect({ node: name, attribute, default: replay[attribute] }).toEqual(
            { node: name, attribute, default: hostDefault },
          );
    }
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      const editor = editorSchema.marks[name]?.spec.attrs ?? {};
      const replay = attributeDefaults(
        artifactReplaySchema.marks[name]?.spec.attrs,
      );
      for (const [attribute, hostDefault] of Object.entries(attributes))
        if (!Object.hasOwn(editor, attribute))
          expect({ mark: name, attribute, default: replay[attribute] }).toEqual(
            { mark: name, attribute, default: hostDefault },
          );
    }
    expect(replayNode("uiPreviewBlock")?.spec.attrs?.isCompleteHtml).toEqual({
      default: true,
    });
  });

  // Where both declare an attribute, replay keeps the editor's default. That
  // is safe while the app writes the attribute whenever the host would: the
  // app omits only a null value, so an editor default of null must not meet
  // a host default that is not null.
  it("keeps the editor's default only where an app-written element reads as the host's", () => {
    const unsafe: string[] = [];
    const differing: string[] = [];
    const check = (
      label: string,
      editor: Readonly<Record<string, AttributeSpec>> | undefined,
      host: Readonly<Record<string, unknown>>,
    ) => {
      for (const [attribute, spec] of Object.entries(editor ?? {})) {
        if (!Object.hasOwn(host, attribute)) continue;
        const hostDefault = host[attribute];
        if (spec.default === hostDefault) continue;
        if (hostDefault !== null && (spec.default ?? null) === null)
          unsafe.push(`${label}.${attribute}`);
        else differing.push(`${label}.${attribute}`);
      }
    };
    for (const [name, contract] of Object.entries(HOST_ARTIFACT_DOCUMENT_NODES))
      check(name, editorSchema.nodes[name]?.spec.attrs, contract.attributes);
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    ))
      check(name, editorSchema.marks[name]?.spec.attrs, attributes);

    expect(unsafe).toEqual([]);
    // The editor gives these a value where the host's default is null. The
    // app then always writes them, so both copies carry the same value.
    expect(differing).toEqual([
      "heading.level",
      "orderedList.start",
      "taskItem.checked",
      "tableCell.colspan",
      "tableCell.rowspan",
      "tableHeader.colspan",
      "tableHeader.rowspan",
    ]);
  });

  it("keeps every editor node, mark and attribute", () => {
    for (const name of Object.keys(editorSchema.nodes)) {
      expect(nodeAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(nodeAttributes(editorSchema, name)),
      );
    }
    for (const name of Object.keys(editorSchema.marks)) {
      expect(markAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(markAttributes(editorSchema, name)),
      );
    }
  });

  // Pins the difference so that a contract change shows up in review. When
  // the host adds a node or an attribute the editor lacks, this list grows.
  it("adds to the editor schema only what the host writes beyond it", () => {
    const additions: string[] = [];
    for (const name of Object.keys(artifactReplaySchema.nodes)) {
      if (!Object.hasOwn(editorSchema.nodes, name)) {
        additions.push(`node ${name}`);
        continue;
      }
      const editor = new Set(nodeAttributes(editorSchema, name));
      for (const attribute of nodeAttributes(artifactReplaySchema, name))
        if (!editor.has(attribute))
          additions.push(`node attribute ${name}.${attribute}`);
    }
    for (const name of Object.keys(artifactReplaySchema.marks)) {
      if (!Object.hasOwn(editorSchema.marks, name)) {
        additions.push(`mark ${name}`);
        continue;
      }
      const editor = new Set(markAttributes(editorSchema, name));
      for (const attribute of markAttributes(artifactReplaySchema, name))
        if (!editor.has(attribute))
          additions.push(`mark attribute ${name}.${attribute}`);
    }

    expect(additions).toEqual([
      "node attribute uiPreviewBlock.isCompleteHtml",
      "node mention",
    ]);
    expect(Object.hasOwn(editorSchema.nodes, "mention")).toBe(false);
    expect(replayNode("mention")?.spec.attrs).toEqual(
      Object.fromEntries(
        Object.entries(hostNode("mention")?.attributes ?? {}).map(
          ([name, hostDefault]) => [name, { default: hostDefault }],
        ),
      ),
    );
  });
});
