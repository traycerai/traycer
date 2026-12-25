import { createLegacyMentionAttachment } from "@/lib/composer/mentions/attachments";
import { splitPromptIntoComposerSegments } from "@/lib/composer/segments";
import type {
  Attachment,
  ComposerPromptSegment,
  MentionAttachment,
} from "@/lib/composer/types";

/** A piece of a sent message's plain text, as its bubble draws it. */
export type SentMessagePart = {
  /** Where in the text it begins. */
  readonly start: number;
} & (
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "mention";
      readonly mention: MentionAttachment;
      /** Whether an attachment names it; without one its text alone does. */
      readonly attached: boolean;
    }
);

/** A sent message's plain text, each mention token in it read as its mention. */
export function sentMessageParts(
  content: string,
  attachments: ReadonlyArray<Attachment>,
): ReadonlyArray<SentMessagePart> {
  const mentionsByPath = new Map(
    attachments
      .filter(
        (attachment): attachment is MentionAttachment =>
          attachment.kind === "mention",
      )
      .map((mention) => [mention.path, mention]),
  );
  const parts: SentMessagePart[] = [];
  let start = 0;
  const addText = (text: string): void => {
    if (text.length > 0) parts.push({ start, kind: "text", text });
    start += text.length;
  };
  const segments = splitPromptIntoComposerSegments(content);
  for (const segment of withClosingMention(segments, mentionsByPath)) {
    if (segment.type === "text") {
      addText(segment.text);
      continue;
    }
    const sent = sentMentionAt(segment.path, mentionsByPath);
    parts.push({
      start,
      kind: "mention",
      mention: sent?.mention ?? createLegacyMentionAttachment(segment.path),
      attached: sent !== null,
    });
    const after = sent?.after ?? "";
    // The token's `@`, and as much of its path as the chip stands for.
    start += 1 + segment.path.length - after.length;
    addText(after);
  }
  return parts;
}

/** A mention token that ends the text, and the text before it. */
const CLOSING_TOKEN = /(^|\s)@([^\s@]+)$/u;

/**
 * The segments with a last token an attachment names drawn as its mention.
 * The split leaves a token that ends the text as text, as it may still be
 * being typed; a sent message's attachment says it was not.
 */
function withClosingMention(
  segments: ReadonlyArray<ComposerPromptSegment>,
  mentionsByPath: ReadonlyMap<string, MentionAttachment>,
): ReadonlyArray<ComposerPromptSegment> {
  const last = segments.at(-1);
  if (last?.type !== "text") return segments;
  const match = CLOSING_TOKEN.exec(last.text);
  if (match === null || sentMentionAt(match[2], mentionsByPath) === null) {
    return segments;
  }
  const before = last.text.slice(0, match.index + match[1].length);
  return [
    ...segments.slice(0, -1),
    ...(before.length === 0 ? [] : [{ type: "text" as const, text: before }]),
    { type: "mention", path: match[2] },
  ];
}

/** What may follow a mention in a sentence without being part of it. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]$/;

/**
 * The attachment a token names, and the text after it: the whole token when
 * an attachment names it, else the longest one left after dropping the
 * sentence's punctuation from its end, which stays as text.
 */
function sentMentionAt(
  token: string,
  mentionsByPath: ReadonlyMap<string, MentionAttachment>,
): { readonly mention: MentionAttachment; readonly after: string } | null {
  let path = token;
  for (;;) {
    const mention = mentionsByPath.get(path);
    if (mention !== undefined) {
      return { mention, after: token.slice(path.length) };
    }
    if (!TRAILING_PUNCTUATION.test(path)) return null;
    path = path.slice(0, -1);
  }
}
