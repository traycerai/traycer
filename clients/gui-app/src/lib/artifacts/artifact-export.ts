import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import { imageSha256HexSchema } from "@traycer/protocol/persistence/epic/images";
import { decodeUnresolvedArtifactImageText } from "@traycer/protocol/common/json-content-serializer";
import { artifactReferenceText } from "@/editor-core/nodes/reference/artifact-reference-node";
import type { ImageBytesResult } from "@/lib/attachments/image-blob-cache";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { sniffImageDimensions } from "@/lib/composer/composer-image-preparation-session";
import { sanitizeUntrustedSvg } from "@/lib/images/untrusted-svg";
import type { JSONContent } from "@tiptap/core";
import type {
  Content,
  ContentText,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { verifiedMarkdown, yieldBetweenExports } from "./export-markdown";

export type ArtifactExportFormat = "markdown" | "pdf";

export interface ArtifactExportSource {
  readonly id: string;
  readonly title: string;
  /**
   * The artifact's body, ALREADY SERIALIZED - not the live fragment.
   *
   * A fragment is only readable while its room is leased, so taking one here
   * made every selected body resident for the whole build: the caller had to
   * hold N leases at once, and a bulk export's memory grew with the combined
   * size of the selection. Text has no such lifetime, so the caller can
   * serialize and release one artifact at a time.
   *
   * A row without either body keeps its path in a guarded archive but
   * contributes no file.
   */
  readonly markdown: string | null;
  /** Stored blocks for the Markdown check after the read completes. */
  readonly markdownInput?: string;
  /** Hosted PDF input retains the attachment hashes that Markdown omits. */
  readonly pdfBody?: string;
  /**
   * The id of this artifact's parent WITHIN THE EXPORT, or `null` for a root.
   *
   * An archive places a parent's children in a folder named after it, next to
   * the parent's own file inside that folder, so a nested export unpacks as the
   * tree the sidebar shows. An id that names no other source in the request is
   * treated as a root, as is any source a malformed cycle would orphan. Every
   * `null` reproduces the flat archive.
   */
  readonly parentId: string | null;
}

export type ArtifactImageReader = (
  artifactId: string,
  hash: string,
) => Promise<ImageBytesResult>;

export interface ArtifactExportRequest {
  readonly readImage?: ArtifactImageReader;
  readonly signal?: AbortSignal;
  readonly artifacts: ReadonlyArray<ArtifactExportSource>;
  readonly format: ArtifactExportFormat;
  readonly archive: boolean;
  readonly archiveTitle: string;
  readonly skipUnreadable?: boolean;
}

export interface ArtifactExportResult {
  readonly blob: Blob;
  readonly suggestedName: string;
}

const UNSAFE_FILENAME_CHARACTERS = new Set([
  "<",
  ">",
  ":",
  '"',
  "/",
  "\\",
  "|",
  "?",
  "*",
]);
const WINDOWS_RESERVED_FILENAME =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function safeFileStem(title: string): string {
  const normalized = Array.from(title.normalize("NFKC"))
    .map((character) => {
      const codePoint = character.codePointAt(0);
      return codePoint === undefined ||
        codePoint <= 31 ||
        codePoint === 127 ||
        UNSAFE_FILENAME_CHARACTERS.has(character)
        ? " "
        : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  const bounded = Array.from(normalized).slice(0, 120).join("");
  const stem = bounded || "artifact";
  return WINDOWS_RESERVED_FILENAME.test(stem) ? `_${stem}` : stem;
}

/**
 * The longest archive path an entry may take, in UTF-16 code units (what
 * Windows counts). Extraction tools that are not long-path aware refuse a path
 * over MAX_PATH (260), and that count includes the folder the archive is
 * unpacked into, so this leaves 60 units for it.
 */
const ARCHIVE_PATH_BUDGET = 200;
/** Room kept on every name in a path for a ` (n)` collision suffix. */
const COLLISION_SUFFIX_RESERVE = 6;
/** Below this a stem stops being recognizable; deeper paths may then exceed the budget. */
const MIN_BUDGETED_STEM = 12;

/** `stem` cut to at most `maxUnits` UTF-16 units, on a code-point boundary. */
function truncateStem(stem: string, maxUnits: number): string {
  if (stem.length <= maxUnits) return stem;
  let truncated = "";
  for (const character of stem) {
    if (truncated.length + character.length > maxUnits) break;
    truncated += character;
  }
  return truncated.replace(/[. ]+$/g, "") || "artifact";
}

/**
 * Claims an entry in one directory and returns its stem, suffixing ` (2)`,
 * ` (3)`... on a clash. `used` holds the directory's ACTUAL entry names,
 * lower-cased: a folder is its stem, a file its stem plus `entrySuffix`. So a
 * folder titled `Plan.md` and a file titled `Plan` (written `Plan.md`) clash,
 * while a folder `Plan/` and a file `Plan.md` - different names on disk - do
 * not.
 */
function claimEntry(
  stem: string,
  entrySuffix: string,
  used: Set<string>,
): string {
  let candidate = stem;
  let suffix = 2;
  while (used.has(`${candidate}${entrySuffix}`.toLocaleLowerCase("en-US"))) {
    candidate = `${stem} (${suffix})`;
    suffix += 1;
  }
  used.add(`${candidate}${entrySuffix}`.toLocaleLowerCase("en-US"));
  return candidate;
}

/**
 * One archive path per source, in request order.
 *
 * A leaf is `<stem>.<ext>` in its parent's directory. A source with children
 * becomes a folder `<stem>/` holding its own `<stem>.<ext>` and its children,
 * so the parent travels with what is nested under it. Entry names are unique
 * per directory, case-insensitively, since most archives are unpacked onto
 * case-insensitive filesystems; a folder and a file are compared by the names
 * they actually take on disk.
 *
 * Stems shrink with depth so every path stays within `ARCHIVE_PATH_BUDGET`. A
 * leaf may take whatever its directory leaves. A folder must leave room for
 * the deepest path beneath it, which carries one name per folder level below
 * plus a file name, so the room left is shared equally among those names: a
 * folder holding only files takes half, one with two levels of folders under
 * it a quarter. A short name leaves its unused share to the names below it.
 */
function archivePaths(
  artifacts: ReadonlyArray<ArtifactExportSource>,
  extension: "md" | "pdf",
): string[] {
  const ids = new Set(artifacts.map((artifact) => artifact.id));
  const childrenByParent = new Map<string, number[]>();
  const rootIndexes: number[] = [];
  artifacts.forEach((artifact, index) => {
    const { parentId } = artifact;
    if (parentId === null || parentId === artifact.id || !ids.has(parentId)) {
      rootIndexes.push(index);
      return;
    }
    const siblings = childrenByParent.get(parentId);
    if (siblings === undefined) {
      childrenByParent.set(parentId, [index]);
    } else {
      siblings.push(index);
    }
  });

  // Folder levels from `id` down, itself included: 0 for a file, 1 for a
  // folder holding only files. A cycle's back edge counts as a file, which is
  // what `place` makes of it.
  const levels = new Map<string, number>();
  const onPath = new Set<string>();
  const folderLevels = (id: string): number => {
    const known = levels.get(id);
    if (known !== undefined) return known;
    if (onPath.has(id)) return 0;
    onPath.add(id);
    let deepest = 0;
    for (const child of childrenByParent.get(id) ?? []) {
      deepest = Math.max(deepest, 1 + folderLevels(artifacts[child].id));
    }
    onPath.delete(id);
    levels.set(id, deepest);
    return deepest;
  };

  // Every placed path is non-empty, so "" doubles as "not placed yet".
  const paths = artifacts.map(() => "");
  const foldered = new Set<string>();
  const place = (
    indexes: readonly number[],
    directory: string,
    used: Set<string>,
  ): void => {
    for (const index of indexes) {
      if (paths[index] !== "") continue;
      const artifact = artifacts[index];
      // A repeated id is one artifact: its children go under the first copy.
      // A child already placed (the far end of a cycle) earns no folder.
      const children = foldered.has(artifact.id)
        ? []
        : (childrenByParent.get(artifact.id) ?? []).filter(
            (child) => child !== index && paths[child] === "",
          );
      foldered.add(artifact.id);
      const fileSuffix = `.${extension}`;
      const available =
        ARCHIVE_PATH_BUDGET - directory.length - fileSuffix.length;
      const isFolder = children.length > 0;
      // `depth` folder names and one file name share what is left, less the
      // `depth` slashes between them; each keeps room for a collision suffix.
      const depth = isFolder ? folderLevels(artifact.id) : 0;
      const stemBudget = Math.max(
        MIN_BUDGETED_STEM,
        Math.floor((available - depth) / (depth + 1)) -
          COLLISION_SUFFIX_RESERVE,
      );
      const baseStem = truncateStem(safeFileStem(artifact.title), stemBudget);
      if (!isFolder) {
        const stem = claimEntry(baseStem, fileSuffix, used);
        paths[index] = `${directory}${stem}${fileSuffix}`;
        continue;
      }
      const stem = claimEntry(baseStem, "", used);
      const folder = `${directory}${stem}/`;
      paths[index] = `${folder}${stem}${fileSuffix}`;
      place(
        children,
        folder,
        new Set([`${stem}${fileSuffix}`.toLocaleLowerCase("en-US")]),
      );
    }
  };
  const rootNames = new Set<string>();
  place(rootIndexes, "", rootNames);
  // A parent cycle has no root to be reached from; its members export at the
  // top level rather than silently dropping out of the archive.
  place(
    artifacts.map((_, index) => index),
    "",
    rootNames,
  );
  return paths;
}

export { serializeArtifactMarkdown } from "./export-markdown";

let pdfMakePromise: Promise<typeof import("pdfmake")> | null = null;

function isVirtualFileSystem(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function virtualFileSystemFromModule(value: unknown): Record<string, string> {
  if (isVirtualFileSystem(value)) return value;
  if (typeof value === "object" && value !== null && "default" in value) {
    const defaultExport: unknown = value.default;
    if (isVirtualFileSystem(defaultExport)) return defaultExport;
  }
  throw new Error("PDF font bundle did not expose a virtual file system.");
}

function loadPdfMake(): Promise<typeof import("pdfmake")> {
  if (pdfMakePromise === null) {
    pdfMakePromise = Promise.all([
      import("pdfmake/build/pdfmake"),
      import("pdfmake/build/vfs_fonts"),
    ])
      .then(([pdfMakeModule, vfsModule]) => {
        pdfMakeModule.default.addVirtualFileSystem(
          virtualFileSystemFromModule(vfsModule),
        );
        return pdfMakeModule.default;
      })
      .catch((error: unknown) => {
        pdfMakePromise = null;
        throw error;
      });
  }
  return pdfMakePromise;
}

function markAttribute(
  node: JSONContent,
  markType: string,
  attribute: string,
): unknown {
  return node.marks?.find((mark) => mark.type === markType)?.attrs?.[attribute];
}

function hasMark(node: JSONContent, markType: string): boolean {
  return node.marks?.some((mark) => mark.type === markType) ?? false;
}

function textDecoration(
  node: JSONContent,
  isLink: boolean,
): "lineThrough" | "underline" | undefined {
  if (hasMark(node, "strike")) return "lineThrough";
  if (isLink) return "underline";
  return undefined;
}

function pdfLeafText(node: JSONContent): string {
  return (
    node.text ||
    stringAttribute(node, "alt") ||
    stringAttribute(node, "label") ||
    stringAttribute(node, "title") ||
    `[${node.type}]`
  );
}

function inlineNodePdfContent(node: JSONContent): Content[] {
  if (node.type === "mention") return [artifactReferenceText(node.attrs ?? {})];
  if (node.type === "image") return [stringAttribute(node, "alt")];
  if (node.type === "hardBreak") return ["\n"];
  if (node.type !== "text")
    return node.content?.length
      ? inlinePdfContent(node.content)
      : [pdfLeafText(node)];

  const href = markAttribute(node, "link", "href");
  const isLink = typeof href === "string";
  const content: ContentText = {
    text: node.text ?? "",
    bold: hasMark(node, "bold") || undefined,
    italics: hasMark(node, "italic") || undefined,
    decoration: textDecoration(node, isLink),
    link: isLink ? href : undefined,
    color: isLink ? "#2563eb" : undefined,
    background: hasMark(node, "code") ? "#f3f4f6" : undefined,
  };
  return [content];
}

function inlinePdfContent(nodes: JSONContent[] | undefined): Content[] {
  return (nodes ?? []).flatMap(inlineNodePdfContent);
}

function listItemPdfContent(node: JSONContent): Content {
  return { stack: blockPdfContent(node.content) };
}

function taskListChildPdfContent(node: JSONContent): Content[] {
  if (node.type === "taskList") return taskListPdfContent(node, true);
  return blockNodePdfContent(node);
}

function taskItemPdfContent(node: JSONContent): Content {
  const children = node.content ?? [];
  const checkedValue: unknown = node.attrs?.checked;
  const checkbox: ContentText = {
    text: checkedValue === true ? "☑ " : "☐ ",
  };
  if (children.length > 0 && children[0].type === "paragraph") {
    const firstChild = children[0];
    return {
      stack: [
        { text: [checkbox, ...inlinePdfContent(firstChild.content)] },
        ...children.slice(1).flatMap(taskListChildPdfContent),
      ],
    };
  }
  return {
    stack: [{ text: [checkbox] }, ...children.flatMap(taskListChildPdfContent)],
  };
}

function taskListPdfContent(node: JSONContent, nested: boolean): Content[] {
  return [
    {
      stack: (node.content ?? []).map(taskItemPdfContent),
      margin: [nested ? 12 : 0, 0, 0, nested ? 0 : 8],
    },
  ];
}

function tableSpan(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 1
    ? value
    : 1;
}

// lightHorizontalLines pads both sides of each interior boundary by 8pt.
const PDF_COLUMN_GUTTER = 16;

// ProseMirror omits covered cells. pdfmake measures every row using the
// first row's width, including slots occupied by spans from earlier rows.
function pdfTableGrid(
  rows: JSONContent[],
  width: number,
): JSONContent[] | null {
  const grid: JSONContent[][] = rows.map(() => []);
  let columns = 0;
  for (const [index, row] of rows.entries()) {
    const slots = grid[index];
    let column = 0;
    for (const cell of row.content ?? []) {
      const colspan = tableSpan(cell.attrs?.colspan);
      const rowspan = Math.min(
        tableSpan(cell.attrs?.rowspan),
        rows.length - index,
      );
      while (slots.slice(column, column + colspan).some(Boolean)) column++;
      // The layout's 16pt gutters alone would consume the entire page.
      // Keep the blocks in reading order without expanding an unbounded span.
      if ((column + colspan - 1) * PDF_COLUMN_GUTTER >= width) return null;
      for (let r = index; r < index + rowspan; r++)
        for (let c = column; c < column + colspan; c++) grid[r][c] = {};
      slots[column] = { ...cell, attrs: { colspan, rowspan } };
      column += colspan;
      columns = Math.max(columns, column);
    }
  }
  return grid.map((slots) => ({
    type: "tableRow",
    content: Array.from({ length: columns }, (_, i) => slots[i] ?? {}),
  }));
}

function tableCellPdfContent(node: JSONContent): TableCell {
  const children = node.content ?? [];
  if (!node.type) return { text: "" };
  return {
    ...(children.length === 1 && children[0].type === "paragraph"
      ? { text: inlinePdfContent(children[0].content) }
      : { stack: blockPdfContent(children) }),
    colSpan: tableSpan(node.attrs?.colspan),
    rowSpan: tableSpan(node.attrs?.rowspan),
    bold: node.type === "tableHeader" || undefined,
    fillColor: node.type === "tableHeader" ? "#f3f4f6" : undefined,
  };
}

function headingPdfContent(node: JSONContent): Content[] {
  const levelValue: unknown = node.attrs?.level;
  const level =
    typeof levelValue === "number" && levelValue >= 1 && levelValue <= 6
      ? levelValue
      : 1;
  return [
    {
      text: inlinePdfContent(node.content),
      style: `heading${level}`,
      margin: [0, level === 1 ? 0 : 8, 0, 6],
    },
  ];
}

function orderedListPdfContent(node: JSONContent): Content[] {
  const startValue: unknown = node.attrs?.start;
  return [
    {
      ol: (node.content ?? []).map(listItemPdfContent),
      start: typeof startValue === "number" ? startValue : undefined,
      margin: [0, 0, 0, 8],
    },
  ];
}

function tablePdfContent(node: JSONContent): Content[] {
  const rows = node.content ?? [];
  const columnCount = rows[0]?.content?.length ?? 0;
  if (!columnCount) return [];
  return [
    {
      table: {
        headerRows: node.attrs?.repeatHeader === true ? 1 : 0,
        widths: Array.from({ length: columnCount }, () => "*"),
        body: rows.map((row) => (row.content ?? []).map(tableCellPdfContent)),
      },
      layout: "lightHorizontalLines",
      margin: [0, 4, 0, 8],
    },
  ];
}

function stringAttribute(node: JSONContent, attribute: string): string {
  const value: unknown = node.attrs?.[attribute];
  return typeof value === "string" ? value : "";
}

function codeSourcePdfContent(source: string): ContentText {
  return {
    text: source,
    fontSize: 9,
    background: "#f3f4f6",
    preserveLeadingSpaces: true,
  };
}

function labeledSourcePdfContent(label: string, source: string): Content[] {
  return [
    {
      stack: [
        { text: label, bold: true, margin: [0, 4, 0, 4] },
        {
          ...codeSourcePdfContent(source),
          margin: [0, 0, 0, 8],
        },
      ],
    },
  ];
}

const LABELED_SOURCE_NODES = [
  {
    type: "mermaidBlock",
    label: "Mermaid source",
    sourceAttribute: "code",
  },
  {
    type: "uiPreviewBlock",
    label: "UI preview source",
    sourceAttribute: "htmlContent",
  },
] as const;

function imagePdfContent(node: JSONContent): Content[] {
  const image = stringAttribute(node, "png");
  const maxWidth: unknown = node.attrs?.maxWidth;
  const maxHeight: unknown = node.attrs?.maxHeight;
  return image && typeof maxWidth === "number" && typeof maxHeight === "number"
    ? [{ image, maxWidth, maxHeight }]
    : [stringAttribute(node, "alt")];
}

function blockNodePdfContent(node: JSONContent): Content[] {
  const labeledSourceConfig = LABELED_SOURCE_NODES.find(
    (config) => config.type === node.type,
  );
  if (labeledSourceConfig !== undefined) {
    return labeledSourcePdfContent(
      labeledSourceConfig.label,
      stringAttribute(node, labeledSourceConfig.sourceAttribute),
    );
  }

  switch (node.type) {
    case "image":
      return imagePdfContent(node);
    case "doc":
      return blockPdfContent(node.content);
    case "heading":
      return headingPdfContent(node);
    case "paragraph":
      return [{ text: inlinePdfContent(node.content), margin: [0, 0, 0, 8] }];
    case "bulletList":
      return [
        {
          ul: (node.content ?? []).map(listItemPdfContent),
          margin: [0, 0, 0, 8],
        },
      ];
    case "taskList":
      return taskListPdfContent(node, false);
    case "orderedList":
      return orderedListPdfContent(node);
    case "blockquote":
      return [
        {
          stack: blockPdfContent(node.content),
          color: "#4b5563",
          margin: [12, 0, 0, 8],
        },
      ];
    case "codeBlock":
      return [
        {
          ...codeSourcePdfContent(
            (node.content ?? []).map((child) => child.text).join(""),
          ),
          margin: [0, 4, 0, 8],
        },
      ];
    case "horizontalRule":
      return [
        {
          canvas: [
            {
              type: "line",
              x1: 0,
              y1: 0,
              x2: 515,
              y2: 0,
              lineWidth: 1,
              lineColor: "#d1d5db",
            },
          ],
          margin: [0, 4, 0, 8],
        },
      ];
    case "table":
      return tablePdfContent(node);
    default: {
      const blocks = blockPdfContent(node.content);
      return blocks.length ? blocks : [pdfLeafText(node)];
    }
  }
}

function blockPdfContent(nodes: JSONContent[] | undefined): Content[] {
  return (nodes ?? []).flatMap(blockNodePdfContent);
}

const PDF_HEADING_STYLES = {
  heading1: { fontSize: 24, bold: true },
  heading2: { fontSize: 20, bold: true },
  heading3: { fontSize: 16, bold: true },
  heading4: { fontSize: 14, bold: true },
  heading5: { fontSize: 12, bold: true },
  heading6: { fontSize: 11, bold: true },
};

// Only decoded pixels cross into pdfmake. Its own image loader accepts URLs
// and a malformed raster can otherwise reject the entire document.
async function picturePng(
  { bytes, mediaType }: ImageBytesResult,
  signal: AbortSignal | undefined,
): Promise<string> {
  let blob: Blob;
  if (mediaType === "image/svg+xml") {
    blob = new Blob([sanitizeUntrustedSvg(new TextDecoder().decode(bytes))], {
      type: mediaType,
    });
  } else {
    const type = sniffImageMimeType(bytes);
    const size = type && sniffImageDimensions(bytes, type);
    if (
      !type ||
      !size ||
      type !== mediaType ||
      size.width * size.height > 64_000_000
    )
      throw new Error("Invalid or oversized picture");
    blob = new Blob([bytes], { type });
  }
  const image = new Image();
  const canvas = document.createElement("canvas");
  const url = URL.createObjectURL(blob);
  const deadline = composeRequestAbort(signal ?? null, 30_000);
  try {
    image.src = url;
    await untilAborted(image.decode(), deadline.signal);
    // Canvas takes the default frame of animated images. A4 minus 40pt
    // margins at 200 dpi bounds the backing store even on a phone.
    const { naturalWidth: w, naturalHeight: h } = image;
    const scale = Math.min(1, (515 * 200) / 72 / w, (761 * 200) / 72 / h);
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas context");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (!png.startsWith("data:image/png;base64,"))
      throw new Error("Could not encode picture");
    return png;
  } finally {
    deadline.clear();
    URL.revokeObjectURL(url);
    canvas.width = 0;
  }
}

function imageDescription(alt: string): string {
  return alt.trim() ? alt : "Image unavailable";
}

async function preparePdfContent(
  root: JSONContent,
  artifactId: string,
  { readImage: read, signal }: ArtifactExportRequest,
) {
  const pictures: JSONContent[] = [];
  const repeatingTables: JSONContent[] = [];
  const cache = new Map<string, string>();
  async function prepareImage(
    node: JSONContent,
    width: number,
    height: number,
  ): Promise<void> {
    signal?.throwIfAborted();
    const src = stringAttribute(node, "src").trim();
    const hash = stringAttribute(node, "attachmentHash");
    node.attrs = { alt: imageDescription(stringAttribute(node, "alt")) };
    if (
      !read ||
      !imageSha256HexSchema.safeParse(hash).success ||
      /^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(src)
    )
      return;
    if (!cache.has(hash)) {
      try {
        const result = await read(artifactId, hash);
        signal?.throwIfAborted();
        cache.set(hash, await picturePng(result, signal));
      } catch {
        signal?.throwIfAborted();
        cache.set(hash, "");
      }
    }
    const png = cache.get(hash);
    if (!png) return;
    pictures.push(node);
    node.attrs.png = png;
    node.attrs.maxWidth = Math.max(1, width);
    node.attrs.maxHeight = height;
  }
  async function visitTable(
    node: JSONContent,
    width: number,
    height: number,
  ): Promise<void> {
    const children = node.content ?? [];
    const rows = pdfTableGrid(children, width);
    if (!rows) {
      node.type = "doc";
      node.content = children.flatMap((row) =>
        (row.content ?? []).flatMap((cell) => cell.content ?? []),
      );
      return visit(node, width, height);
    }
    node.content = rows;
    const cells = rows[0]?.content ?? [];
    // A header spanning into the body cannot repeat independently.
    const repeatHeader =
      cells.some((cell) => cell.type === "tableHeader") &&
      cells.every((cell) => tableSpan(cell.attrs?.rowspan) === 1);
    node.attrs = { repeatHeader };
    if (repeatHeader) repeatingTables.push(node);
    const columnWidth = width / Math.max(1, cells.length);
    for (const row of rows) {
      for (const cell of row.content ?? []) {
        if (!cell.content) continue;
        const cellWidth =
          columnWidth * tableSpan(cell.attrs?.colspan) - PDF_COLUMN_GUTTER;
        await visit(cell, cellWidth, Math.max(1, height - 64));
      }
    }
  }

  async function visit(
    node: JSONContent,
    width: number,
    height: number,
  ): Promise<void> {
    if (node.type === "image") return prepareImage(node, width, height);
    const children = node.content ?? [];
    const only = children[0];
    if (
      node.type === "paragraph" &&
      children.length === 1 &&
      only.type === "text" &&
      only.text &&
      !only.marks?.length
    ) {
      const image = decodeUnresolvedArtifactImageText(only.text);
      if (image)
        node.content = [{ type: "text", text: imageDescription(image.alt) }];
      return;
    }
    if (node.type === "table") return visitTable(node, width, height);
    if (
      node.type === "listItem" ||
      node.type === "blockquote" ||
      node.type === "taskItem"
    )
      width -= 24;
    for (const child of children)
      if (child.type !== "text") await visit(child, width, height);
  }
  await visit(root, 515, 761);
  return { pictures, repeatingTables };
}

async function pdfBytes(
  artifact: ArtifactExportSource,
  body: string,
  request: ArtifactExportRequest,
): Promise<Uint8Array<ArrayBuffer>> {
  const pdfMake = await loadPdfMake();
  const doc: unknown =
    artifact.pdfBody === undefined
      ? artifactDocumentBundle.markdownManager.parse(body)
      : JSON.parse(body);
  if (!artifactDocumentBundle.isJsonContent(doc))
    throw new Error("Invalid PDF document");
  const { pictures, repeatingTables } = await preparePdfContent(
    doc,
    artifact.id,
    request,
  );
  const render = () => {
    request.signal?.throwIfAborted();
    const definition: TDocumentDefinitions = {
      content: blockPdfContent(doc.content),
      defaultStyle: { font: "Roboto", fontSize: 11, lineHeight: 1.25 },
      styles: PDF_HEADING_STYLES,
    };
    return pdfMake.createPdf(definition).getBlob();
  };
  let blob: Blob | undefined;
  try {
    blob = await render();
  } catch (error) {
    if (
      request.signal?.aborted ||
      (!pictures.length && !repeatingTables.length)
    )
      throw error;
    // A repeating header can exceed a page on its own or crowd out a
    // picture. Rebuild from the snapshot because pdfmake mutates its input.
    if (repeatingTables.length) {
      for (const table of repeatingTables)
        table.attrs = { repeatHeader: false };
      try {
        blob = await render();
      } catch (retryError) {
        request.signal?.throwIfAborted();
        if (!pictures.length) throw retryError;
      }
    }
  }
  if (!blob) {
    for (const picture of pictures) delete picture.attrs?.png;
    blob = await render();
  }
  return new Uint8Array(await blob.arrayBuffer());
}

async function buildExportFiles(
  request: ArtifactExportRequest,
  filenames: readonly string[],
) {
  // Release each document and its decoded pictures before starting the next.
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [index, artifact] of request.artifacts.entries()) {
    request.signal?.throwIfAborted();
    const body =
      request.format === "pdf"
        ? (artifact.pdfBody ?? artifact.markdown)
        : artifact.markdown;
    if (body === null) {
      if (request.skipUnreadable) continue;
      throw new Error(
        `Artifact "${artifact.title}" is unavailable for export.`,
      );
    }
    if (request.format === "pdf") {
      files.set(filenames[index], await pdfBytes(artifact, body, request));
      continue;
    }
    if (files.size > 0) {
      await yieldBetweenExports();
      request.signal?.throwIfAborted();
    }
    let markdown = body;
    if (artifact.markdownInput !== undefined) {
      const doc: unknown = JSON.parse(artifact.markdownInput);
      if (artifactDocumentBundle.isJsonContent(doc))
        markdown = verifiedMarkdown(doc, body);
    }
    files.set(filenames[index], new TextEncoder().encode(markdown));
  }
  request.signal?.throwIfAborted();
  return files;
}

export async function createArtifactExport(
  request: ArtifactExportRequest,
): Promise<ArtifactExportResult> {
  if (request.artifacts.length === 0) {
    throw new Error("Select at least one artifact to export.");
  }
  if (!request.archive && request.artifacts.length !== 1) {
    throw new Error("Individual export requires exactly one artifact.");
  }
  const extension = request.format === "markdown" ? "md" : "pdf";
  // The path budget is about unpacking an archive; a single file goes through
  // a save dialog and keeps the name it has always had.
  const filenames = request.archive
    ? archivePaths(request.artifacts, extension)
    : [`${safeFileStem(request.artifacts[0].title)}.${extension}`];
  const files = await buildExportFiles(request, filenames);
  const first = files.get(filenames[0]);
  if (files.size === 0) {
    throw new Error("No artifacts could be exported.");
  }
  if (request.archive) {
    const { zipSync } = await import("fflate");
    return {
      blob: new Blob([zipSync(Object.fromEntries(files))], {
        type: "application/zip",
      }),
      suggestedName: `${safeFileStem(request.archiveTitle)}.zip`,
    };
  }
  if (first === undefined) throw new Error("No artifacts could be exported.");

  const mimeType =
    request.format === "markdown"
      ? "text/markdown;charset=utf-8"
      : "application/pdf";
  return {
    blob: new Blob([Uint8Array.from(first)], { type: mimeType }),
    suggestedName: filenames[0],
  };
}
