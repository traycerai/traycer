/**
 * Source of truth for epic node kinds, display registries, and tree
 * conversion for chats, terminals, Markdown artifacts and object artifacts.
 * `Record<EpicNodeKind, …>` tables below fail compilation until every
 * key is filled in when a kind is added.
 */
import {
  FileCode,
  BookOpen,
  ClipboardCheck,
  FileText,
  File,
  FileHeadphone,
  FileImage,
  FilePlay,
  PanelsTopLeft,
  MessageSquare,
  Terminal,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import type { TreeNodeNested } from "@/lib/tree-types";
import { buildTreeFromFlatRecords } from "@/lib/tree-utils";
import {
  markdownArtifactKindSchema,
  type MarkdownArtifactKind,
  type EpicArtifactKind,
} from "@traycer/protocol/common/registry";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export type EpicNodeKind = EpicArtifactKind | "chat" | "terminal";

export const EPIC_NODE_KINDS: ReadonlyArray<EpicNodeKind> = [
  "chat",
  ...markdownArtifactKindSchema.options,
  "html",
  "canvas",
  "file",
  "terminal",
];

const EPIC_ARTIFACT_KIND_SET: ReadonlySet<string> = new Set([
  ...markdownArtifactKindSchema.options,
  "html",
  "canvas",
  "file",
]);

export function isEpicArtifactKind(
  value: string | null | undefined,
): value is EpicArtifactKind {
  return (
    value !== null && value !== undefined && EPIC_ARTIFACT_KIND_SET.has(value)
  );
}

/**
 * The kinds {@link isMarkdownArtifactKind} admits, strictly ascending: the
 * spelling a set of kinds takes in an `epic.index.*` request.
 */
export const MARKDOWN_ARTIFACT_KINDS: readonly MarkdownArtifactKind[] = [
  "review",
  "spec",
  "story",
  "ticket",
];

// Markdown editing and sidebar comments require a Markdown body.
export function isMarkdownArtifactKind(
  value: string | null | undefined,
): value is MarkdownArtifactKind {
  return (
    value === "spec" ||
    value === "ticket" ||
    value === "story" ||
    value === "review"
  );
}

/** Kinds one artifact can be shared as on its own, outside its task. */
export function isShareableArtifactKind(
  value: string | null | undefined,
): boolean {
  return isMarkdownArtifactKind(value) || value === "html" || value === "file";
}

/**
 * Kinds the create menus author themselves: a markdown body, or an empty
 * canvas the host seeds and projects to disk. HTML and file artifacts still
 * need a source file, so they are created by writing files.
 */
export type CreatableArtifactKind = MarkdownArtifactKind | "canvas";

export function isCreatableArtifactKind(
  value: string | null | undefined,
): value is CreatableArtifactKind {
  return isMarkdownArtifactKind(value) || value === "canvas";
}

const EPIC_NODE_KIND_SET: ReadonlySet<string> = new Set(EPIC_NODE_KINDS);

// Single home for node-kind identity (mirrors `isEpicArtifactKind`). Accepts
// `unknown` so callers validating untrusted persisted/wire data can guard a
// raw `type` field directly.
export function isEpicNodeKind(value: unknown): value is EpicNodeKind {
  return typeof value === "string" && EPIC_NODE_KIND_SET.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Display data attached to each tree node. */
export interface EpicNodeData {
  name: string;
  type: EpicNodeKind;
  hostId: string;
}

/**
 * Canonical icon, default icon color, and default-name registries for
 * `EpicNodeKind`. Owned here so sidebars, the store (for newly-created
 * record names), and any other consumer render a single consistent
 * identity per kind.
 */
export const EPIC_NODE_ICONS: Readonly<Record<EpicNodeKind, LucideIcon>> = {
  chat: MessageSquare,
  spec: FileText,
  ticket: Ticket,
  story: BookOpen,
  review: ClipboardCheck,
  html: FileCode,
  canvas: PanelsTopLeft,
  file: File,
  terminal: Terminal,
};

/**
 * A file artifact's glyph names the viewer it opens in, so a video reads as
 * playable before it is opened. PDF, Word, PowerPoint and text keep the plain
 * file: the lined page is already the spec's glyph. A file whose viewer is not
 * known keeps `EPIC_NODE_ICONS.file`.
 */
export const FILE_ARTIFACT_VIEWER_ICONS: Readonly<
  Record<ArtifactFileViewer, LucideIcon>
> = {
  video: FilePlay,
  audio: FileHeadphone,
  image: FileImage,
  pdf: File,
  docx: File,
  pptx: File,
  text: File,
};

export const EPIC_NODE_LABELS: Readonly<Record<EpicNodeKind, string>> = {
  chat: "Agent",
  spec: "Spec",
  ticket: "Ticket",
  story: "Story",
  review: "Review",
  html: "HTML",
  canvas: "Canvas",
  file: "File",
  terminal: "Terminal",
};

/**
 * Lower-case noun naming a node inside a sentence - destructive confirmations,
 * summaries, and similar prose.
 *
 * `chat` collapses to **agent**: Agent is the durable entity the action
 * operates on and Chat is only the interface used to reach it, so
 * "Delete agent "Foo"?" is the truthful sentence.
 */
export const EPIC_NODE_SENTENCE_NOUNS: Readonly<Record<EpicNodeKind, string>> =
  {
    chat: "agent",
    spec: "spec",
    ticket: "ticket",
    story: "story",
    review: "review",
    html: "HTML artifact",
    canvas: "canvas",
    file: "file",
    terminal: "terminal",
  };

export type EpicNodeIconColors = Readonly<Record<EpicNodeKind, string>>;

export const DEFAULT_EPIC_NODE_ICON_COLORS: EpicNodeIconColors = {
  chat: "#38bdf8",
  spec: "#fbbf24",
  ticket: "#a78bfa",
  story: "#34d399",
  review: "#fb7185",
  html: "#38bdf8",
  canvas: "#a78bfa",
  file: "#94a3b8",
  terminal: "#94a3b8",
};

/** Whether any kind has a color of its own. By value: a saved set is a copy. */
export function hasCustomEpicNodeIconColors(
  colors: EpicNodeIconColors,
): boolean {
  return EPIC_NODE_KINDS.some(
    (kind) => colors[kind] !== DEFAULT_EPIC_NODE_ICON_COLORS[kind],
  );
}

function createEpicNodeIconColors(
  getColor: (kind: EpicNodeKind) => string,
): EpicNodeIconColors {
  return {
    chat: getColor("chat"),
    spec: getColor("spec"),
    ticket: getColor("ticket"),
    story: getColor("story"),
    review: getColor("review"),
    html: getColor("html"),
    canvas: getColor("canvas"),
    file: getColor("file"),
    terminal: getColor("terminal"),
  };
}

export function normalizeEpicNodeIconColor(value: string): string | null {
  return HEX_COLOR_PATTERN.test(value) ? value.toLowerCase() : null;
}

export function normalizeEpicNodeIconColors(
  value: unknown,
): EpicNodeIconColors {
  if (!isRecord(value)) return DEFAULT_EPIC_NODE_ICON_COLORS;
  return createEpicNodeIconColors((kind) =>
    typeof value[kind] === "string"
      ? (normalizeEpicNodeIconColor(value[kind]) ??
        DEFAULT_EPIC_NODE_ICON_COLORS[kind])
      : DEFAULT_EPIC_NODE_ICON_COLORS[kind],
  );
}

/**
 * Empty-document hint per artifact kind, rendered by the Tiptap `Placeholder`
 * extension while the doc is empty and the editor is editable - a fresh
 * manually-created artifact tells the user where to start typing (and what
 * the surface is for) without ever entering the document. A `Record` so a new
 * artifact kind fails compilation until its hint is written.
 */
export const EPIC_NODE_PLACEHOLDER_TEXT: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "Describe what you want to build — goals, requirements, constraints…",
  ticket: "Describe this ticket — what needs to change and how to verify it…",
  story: "Describe this story — the user journey this work serves…",
  review: "Write this review — findings, decisions, and follow-ups…",
};

export const DEFAULT_EPIC_NODE_NAMES: Readonly<Record<EpicNodeKind, string>> = {
  chat: "New agent",
  spec: "New spec",
  ticket: "New ticket",
  story: "New story",
  review: "New review",
  html: "New HTML artifact",
  canvas: "New canvas",
  file: "New file",
  terminal: "Terminal",
};

/**
 * Flat node record - mirrors the shape that the backend will eventually
 * return. Each node has a unique `id` and an optional `parentId` that
 * points to its parent in the hierarchy.
 *
 * `hostId` is the host that hosts the
 * artifact's Y.Doc projection. Stamped at create time and stable for
 * the artifact's lifetime - chat / terminal artifacts are bound to a
 * host for life, and the binding rides through every sidebar
 * projection into `EpicNodeRef.hostId`.
 */
export interface EpicNodeRecord {
  id: string;
  parentId: string | null;
  name: string;
  type: EpicNodeKind;
  hostId: string;
}

// ---------------------------------------------------------------------------
// Tree builder
// ---------------------------------------------------------------------------

/**
 * Converts a flat list of `EpicNodeRecord`s into the nested
 * `TreeNodeNested<EpicNodeData>[]` format expected by `TreeView`.
 *
 * Records whose `parentId` is `null` or references an unknown id become
 * root nodes. Maintains insertion order within each level.
 */
export function buildEpicNodeTree(
  records: ReadonlyArray<EpicNodeRecord>,
): TreeNodeNested<EpicNodeData>[] {
  return buildTreeFromFlatRecords(records, {
    getId: (record) => record.id,
    getParentId: (record) => record.parentId,
    getData: (record) => ({
      name: record.name,
      type: record.type,
      hostId: record.hostId,
    }),
    isGroup: (_record, children) => children.length > 0,
  });
}
