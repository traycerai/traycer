import type { JsonContent } from "@traycer/protocol/common/registry";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * A sent message's comments while it is edited. The message stores their
 * pictures among its images; the edit holds them here, beside its text.
 */
export interface EditedMessageComments {
  readonly kept: ReadonlyArray<BrowserAnnotationRecord>;
  /** The stored image of each comment that has one, by annotation id. */
  readonly pictures: ReadonlyMap<string, JsonContent>;
}

/**
 * The edit of a message starts with its comments beside the text, which then
 * has no pictures of theirs. `records` is `undefined` where the edit can't
 * keep them, and the text stays as it was sent.
 */
export function beginMessageEdit(
  content: JsonContent,
  records: ReadonlyArray<BrowserAnnotationRecord> | undefined,
): {
  readonly content: JsonContent;
  readonly comments: EditedMessageComments | null;
} {
  if (records === undefined || records.length === 0)
    return { content, comments: null };
  const pictures = new Map<string, JsonContent>();
  // A comment's picture carries its record's file name. One with the same bytes
  // and another name is another comment's or the person's own, and stays.
  const pending = records.filter((record) => record.imageHash !== null);
  const claim = (image: JsonContent): boolean => {
    const index = pending.findLastIndex(
      (record) =>
        record.imageHash === image.attrs?.hash &&
        record.imageFileName === image.attrs.fileName,
    );
    if (index === -1) return false;
    const [record] = pending.splice(index, 1);
    pictures.set(record.annotationId, image);
    return true;
  };
  const own = withoutClaimedImages(content, claim);
  return {
    content:
      own === null || own.content?.length === 0
        ? { ...content, content: [{ type: "paragraph" }] }
        : own,
    comments: { kept: records, pictures },
  };
}

/** `null` for an image that was claimed, or a node that held nothing else. */
function withoutClaimedImages(
  node: JsonContent,
  claim: (image: JsonContent) => boolean,
): JsonContent | null {
  if (node.type === "imageAttachment") return claim(node) ? null : node;
  const children = node.content;
  if (children === undefined || children.length === 0) return node;
  const left: JsonContent[] = [];
  let changed = false;
  for (const child of children.toReversed()) {
    const next = withoutClaimedImages(child, claim);
    changed ||= next !== child;
    if (next !== null) left.push(next);
  }
  if (!changed) return node;
  return left.length === 0 ? null : { ...node, content: left.toReversed() };
}

/** An edited text as it is sent: the kept comments' pictures last, as in a new message. */
export function withKeptCommentPictures(
  content: JsonContent,
  comments: EditedMessageComments | null,
): JsonContent {
  const images = (comments?.kept ?? []).flatMap(
    ({ annotationId }) => comments?.pictures.get(annotationId) ?? [],
  );
  return images.length === 0
    ? content
    : { ...content, content: [...(content.content ?? []), ...images] };
}

/** What an edit sends of `comments`, as the wire's own field reads it. */
export function keptAnnotationIds(
  comments: EditedMessageComments | null,
  original: Pick<ChatMessage, "browserAnnotations"> | null,
): ReadonlyArray<string> | null | undefined {
  if (comments !== null)
    return comments.kept.map(({ annotationId }) => annotationId);
  return original !== null && !messageHasComments(original) ? null : undefined;
}

export function messageHasComments(
  message: Pick<ChatMessage, "browserAnnotations"> | null,
): boolean {
  return (message?.browserAnnotations?.length ?? 0) > 0;
}

/** Whether an edit has anything to send: content, or a comment it keeps. */
export function editIsSubmittable(
  content: JsonContent,
  comments: EditedMessageComments | null,
): boolean {
  return (comments?.kept.length ?? 0) > 0 || contentIsSubmittable(content);
}
