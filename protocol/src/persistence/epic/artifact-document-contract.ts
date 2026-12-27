/**
 * What the host can write into an artifact body: every node and mark its
 * artifact document schema declares, with each attribute it can set and that
 * attribute's default.
 *
 * The host's schema lives outside this repository, so a client cannot import
 * it. This record is the copy a client reads bodies by. The host keeps it
 * exact with a test beside its schema that compares the two and fails when
 * the host adds, removes or changes a node, a mark, an attribute or an
 * attribute's default. A client keeps up with it through its own tests
 * against this record.
 *
 * An attribute's default is the value the host reads for an element that
 * lacks the attribute. The host writes every attribute whose value is not
 * null, so an element the host has written carries a non-null default
 * explicitly, while an element written by a client that does not declare the
 * attribute lacks it. A client that reads both must give a missing attribute
 * this default for the two to compare equal.
 *
 * Attributes are listed in the order the host declares them.
 */
export type ArtifactDocumentAttributeDefault = string | number | boolean | null;

export type ArtifactDocumentAttributesContract = Readonly<
  Record<string, ArtifactDocumentAttributeDefault>
>;

export interface ArtifactDocumentNodeContract {
  readonly inline: boolean;
  readonly atom: boolean;
  readonly attributes: ArtifactDocumentAttributesContract;
}

export const HOST_ARTIFACT_DOCUMENT_NODES: Readonly<
  Record<string, ArtifactDocumentNodeContract>
> = {
  doc: { inline: false, atom: false, attributes: {} },
  paragraph: { inline: false, atom: false, attributes: {} },
  text: { inline: true, atom: true, attributes: {} },
  hardBreak: { inline: true, atom: true, attributes: {} },
  blockquote: { inline: false, atom: false, attributes: {} },
  horizontalRule: { inline: false, atom: true, attributes: {} },
  image: {
    inline: false,
    atom: true,
    attributes: {
      src: null,
      alt: null,
      attachmentHash: null,
      mediaType: null,
      href: null,
      title: null,
      linkTitle: null,
    },
  },
  heading: { inline: false, atom: false, attributes: { level: null } },
  bulletList: { inline: false, atom: false, attributes: {} },
  orderedList: { inline: false, atom: false, attributes: { start: null } },
  listItem: { inline: false, atom: false, attributes: {} },
  taskList: { inline: false, atom: false, attributes: {} },
  taskItem: { inline: false, atom: false, attributes: { checked: null } },
  codeBlock: { inline: false, atom: false, attributes: { language: null } },
  table: { inline: false, atom: false, attributes: {} },
  tableRow: { inline: false, atom: false, attributes: {} },
  tableCell: {
    inline: false,
    atom: false,
    attributes: { colspan: null, rowspan: null, colwidth: null },
  },
  tableHeader: {
    inline: false,
    atom: false,
    attributes: { colspan: null, rowspan: null, colwidth: null },
  },
  mermaidBlock: { inline: false, atom: true, attributes: { code: "" } },
  uiPreviewBlock: {
    inline: false,
    atom: true,
    attributes: { htmlContent: "", title: "UI Preview", isCompleteHtml: true },
  },
  mention: {
    inline: true,
    atom: true,
    attributes: {
      contextType: null,
      id: null,
      epicId: null,
      label: null,
      path: null,
      relPath: null,
      artifactId: null,
      artifactType: null,
    },
  },
};

export const HOST_ARTIFACT_DOCUMENT_MARKS: Readonly<
  Record<string, ArtifactDocumentAttributesContract>
> = {
  bold: {},
  italic: {},
  strike: {},
  code: {},
  underline: {},
  link: { href: null, target: null, title: null },
  threadAnchor: { threadId: null },
};
