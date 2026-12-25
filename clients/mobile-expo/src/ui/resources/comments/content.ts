import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import type { JsonContent } from "@traycer/protocol/common/registry";

/** Someone an @name in a comment stands for. */
export interface Mentioned {
  readonly id: string;
  readonly label: string;
}

/** A comment as it stands in a text field. */
export interface CommentDraft {
  readonly text: string;
  readonly people: readonly Mentioned[];
  /** The text is markdown, because the comment has formatting to keep. */
  readonly formatted: boolean;
}

export const NEW_COMMENT: CommentDraft = {
  text: "",
  people: [],
  formatted: false,
};

/** Splits the @names out of some text. */
function withPeople(
  node: JsonContent,
  people: readonly Mentioned[],
): JsonContent[] {
  const text = node.text ?? "";
  for (const { id, label } of people) {
    const name = `@${label}`;
    for (
      let at = text.indexOf(name);
      at >= 0;
      at = text.indexOf(name, at + 1)
    ) {
      const after = text.slice(at + name.length);
      if (/^[\p{L}\p{N}_]/u.test(after)) continue;
      return [
        ...withPeople({ ...node, text: text.slice(0, at) }, people),
        {
          type: "mention",
          attrs: { id, label, mentionSuggestionChar: "@" },
        },
        ...withPeople({ ...node, text: after }, people),
      ];
    }
  }
  return text === "" ? [] : [node];
}

/** A line break inside a paragraph is one the reader sees. */
function withBreaks(node: JsonContent): JsonContent[] {
  return (node.text ?? "")
    .split("\n")
    .flatMap((text, index) => [
      ...(index === 0 ? [] : [{ type: "hardBreak" }]),
      ...(text === "" ? [] : [{ ...node, text }]),
    ]);
}

function mapText(
  node: JsonContent,
  change: (text: JsonContent) => JsonContent[],
): JsonContent {
  if (node.content === undefined || node.type === "codeBlock") return node;
  return {
    ...node,
    content: node.content.flatMap((child) =>
      child.type === "text" ? change(child) : [mapText(child, change)],
    ),
  };
}

/** What a comment is stored as. A plain one has a paragraph per line. */
export function commentContent(draft: CommentDraft): JsonContent {
  const text = draft.text.trim().replace(/\r\n?/g, "\n");
  // The longest name first, so that a name is not taken for one it starts with.
  const people = [...draft.people].sort(
    (a, b) => b.label.length - a.label.length,
  );
  if (draft.formatted)
    return mapText(artifactDocumentBundle.markdownManager.parse(text), (node) =>
      withPeople(node, people).flatMap((part) =>
        part.type === "text" ? withBreaks(part) : [part],
      ),
    );
  return {
    type: "doc",
    content: text.split("\n").map((line) =>
      line === ""
        ? { type: "paragraph" }
        : {
            type: "paragraph",
            content: withPeople({ type: "text", text: line }, people),
          },
    ),
  };
}

function mentionedIn(node: JsonContent): Mentioned[] {
  if (node.type !== "mention") return (node.content ?? []).flatMap(mentionedIn);
  const { id, label } = node.attrs ?? {};
  return typeof id === "string"
    ? [{ id, label: typeof label === "string" && label !== "" ? label : id }]
    : [];
}

function named(node: JsonContent): JsonContent {
  if (node.type === "mention")
    return {
      type: "text",
      text: mentionedIn(node)
        .map(({ label }) => `@${label}`)
        .join(""),
    };
  return node.content === undefined
    ? node
    : { ...node, content: node.content.map(named) };
}

function isPlain(content: JsonContent): boolean {
  return (content.content ?? []).every(
    (block) =>
      block.type === "paragraph" &&
      (block.content ?? []).every(
        ({ type, marks = [] }) =>
          (type === "text" || type === "mention") && marks.length === 0,
      ),
  );
}

/** A stored comment, to be changed. */
export function commentDraft(content: JsonContent): CommentDraft {
  const people = mentionedIn(content);
  const words = named(content);
  if (isPlain(content))
    return {
      text: (words.content ?? [])
        .map((line) => (line.content ?? []).map(({ text }) => text).join(""))
        .join("\n"),
      people,
      formatted: false,
    };
  return {
    text: artifactDocumentBundle.markdownManager.serialize(words).trim(),
    people,
    formatted: true,
  };
}

const BREAKS = /\r\n?|\n/g;

/** A comment's words as Markdown, which the chat's renderer draws. */
export function commentMarkdown(node: JsonContent): string {
  switch (node.type) {
    case "doc":
      return (node.content ?? []).map(commentMarkdown).join("\n\n");
    case "bulletList":
      return (node.content ?? [])
        .map((item) => `- ${indented(item, "  ")}`)
        .join("\n");
    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, index) => `${start + index}. ${indented(item, "   ")}`)
        .join("\n");
    }
    case "hardBreak":
      return "  \n";
    case "mention": {
      const label = node.attrs?.label ?? node.attrs?.id;
      return typeof label === "string" ? `**@${escaped(label)}**` : "";
    }
    case "text":
      return marked(node);
    default:
      return (
        (node.content ?? []).map(commentMarkdown).join("") ||
        escaped(node.text ?? "")
      );
  }
}

function indented(item: JsonContent, space: string): string {
  return (item.content ?? [])
    .map(commentMarkdown)
    .join("\n\n")
    .replace(BREAKS, `\n${space}`);
}

function escaped(text: string): string {
  return text.replace(/[\\`*_{}[\]<>()#+\-.!|~]/g, "\\$&");
}

function marked(node: JsonContent): string {
  const text = node.text ?? "";
  const marks = new Set((node.marks ?? []).map((mark) => mark.type));
  if (marks.has("code")) return "`" + text.replace(/`/g, "’") + "`";
  let value = escaped(text);
  if (marks.has("bold")) value = `**${value}**`;
  if (marks.has("italic")) value = `*${value}*`;
  if (marks.has("strike")) value = `~~${value}~~`;
  return value;
}
