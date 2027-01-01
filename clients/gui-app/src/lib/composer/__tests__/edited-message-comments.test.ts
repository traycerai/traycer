import { describe, expect, it } from "vitest";
import {
  beginMessageEdit,
  editIsSubmittable,
  keptAnnotationIds,
  withKeptCommentPictures,
  type EditedMessageComments,
} from "@/lib/composer/edited-message-comments";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  commentRecord,
  docWith,
  imageNode,
  paragraphOf,
} from "./edited-message-comment-fixtures";

const ONE = commentRecord("one", "a".repeat(64));
const TWO = commentRecord("two", "b".repeat(64));
const BARE = commentRecord("bare", null);

const PICTURE_ONE = imageNode("picture-one", "a".repeat(64));
const PICTURE_TWO = imageNode("picture-two", "b".repeat(64));
const OWN = imageNode("own", "c".repeat(64));

const EMPTY = docWith({ type: "paragraph" });

function commentsOf(
  kept: EditedMessageComments["kept"],
): EditedMessageComments {
  return { kept, pictures: new Map() };
}

describe("beginMessageEdit", () => {
  it.each([
    { name: "there are none", records: [] },
    { name: "the edit can't keep them", records: undefined },
  ])("leaves the text as sent where $name", ({ records }) => {
    const sent = docWith(paragraphOf("hi"), PICTURE_ONE);

    const begun = beginMessageEdit(sent, records);

    expect(begun.content).toBe(sent);
    expect(begun.comments).toBeNull();
  });

  it("takes the comments' pictures out of the text, and sends them back last in the comments' order", () => {
    const { content, comments } = beginMessageEdit(
      docWith(paragraphOf("hi"), OWN, PICTURE_ONE, PICTURE_TWO),
      [ONE, TWO],
    );

    expect(content).toStrictEqual(docWith(paragraphOf("hi"), OWN));
    expect(comments?.kept).toStrictEqual([ONE, TWO]);
    expect(withKeptCommentPictures(content, comments)).toStrictEqual(
      docWith(paragraphOf("hi"), OWN, PICTURE_ONE, PICTURE_TWO),
    );
  });

  it("leaves the person's own image with a comment's bytes in its place", () => {
    const own = imageNode("own-twin", "a".repeat(64));

    const { content, comments } = beginMessageEdit(
      docWith(own, paragraphOf("hi"), PICTURE_ONE),
      [ONE],
    );

    expect(content).toStrictEqual(docWith(own, paragraphOf("hi")));
    expect(comments?.pictures).toStrictEqual(new Map([["one", PICTURE_ONE]]));
  });

  it("gives each of two comments with the same bytes its own picture, in order", () => {
    const first = imageNode("first", "a".repeat(64));
    const second = imageNode("second", "a".repeat(64));

    const { comments } = beginMessageEdit(docWith(first, second), [
      ONE,
      commentRecord("again", "a".repeat(64)),
    ]);

    expect(comments?.pictures).toStrictEqual(
      new Map([
        ["again", second],
        ["one", first],
      ]),
    );
  });

  it.each([
    {
      where: "beside text in a paragraph",
      sent: docWith({
        type: "paragraph",
        content: [{ type: "text", text: "hi" }, PICTURE_ONE],
      }),
      left: docWith(paragraphOf("hi")),
    },
    {
      where: "alone in a list item",
      sent: docWith(paragraphOf("hi"), {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [PICTURE_ONE] }],
          },
        ],
      }),
      left: docWith(paragraphOf("hi")),
    },
  ])("finds a picture $where", ({ sent, left }) => {
    const { content, comments } = beginMessageEdit(sent, [ONE]);

    expect(content).toStrictEqual(left);
    expect(comments?.pictures).toStrictEqual(new Map([["one", PICTURE_ONE]]));
  });

  it("starts a message of pictures only as an empty paragraph", () => {
    const { content } = beginMessageEdit(docWith(PICTURE_ONE, PICTURE_TWO), [
      ONE,
      TWO,
    ]);

    expect(content).toStrictEqual(EMPTY);
  });

  it("keeps a comment without a picture, and every image with it", () => {
    const sent = docWith(paragraphOf("hi"), OWN);

    const { content, comments } = beginMessageEdit(sent, [BARE]);

    expect(content).toStrictEqual(sent);
    expect(comments?.kept).toStrictEqual([BARE]);
    expect(comments?.pictures).toStrictEqual(new Map());
    expect(withKeptCommentPictures(content, comments)).toBe(content);
  });

  it("drops only a removed comment's picture from the send", () => {
    const { content, comments } = beginMessageEdit(
      docWith(paragraphOf("hi"), OWN, PICTURE_ONE, PICTURE_TWO),
      [ONE, TWO],
    );
    if (comments === null) throw new Error("expected comments");

    expect(
      withKeptCommentPictures(content, { ...comments, kept: [TWO] }),
    ).toStrictEqual(docWith(paragraphOf("hi"), OWN, PICTURE_TWO));
  });

  it("gives the same text and comments when a sent edit is edited again", () => {
    const records = [ONE, BARE, TWO];
    const first = beginMessageEdit(
      docWith(paragraphOf("hi"), OWN, PICTURE_ONE, PICTURE_TWO),
      records,
    );

    const sent = buildSubmittedChatJSONContent(
      withKeptCommentPictures(first.content, first.comments),
      null,
    );
    const second = beginMessageEdit(sent, records);

    expect(second).toStrictEqual(first);
    expect(
      buildSubmittedChatJSONContent(
        withKeptCommentPictures(second.content, second.comments),
        null,
      ),
    ).toStrictEqual(sent);
  });
});

describe("keptAnnotationIds", () => {
  it.each([
    {
      name: "the kept ids, where the edit shows comments",
      comments: commentsOf([TWO, ONE]),
      original: { browserAnnotations: [ONE, TWO] },
      expected: ["two", "one"],
    },
    {
      name: "null, for a message without comments",
      comments: null,
      original: { browserAnnotations: [] },
      expected: null,
    },
    {
      name: "nothing, for comments the edit does not show",
      comments: null,
      original: { browserAnnotations: [ONE] },
      expected: undefined,
    },
    {
      name: "nothing, where the message is not known",
      comments: null,
      original: null,
      expected: undefined,
    },
  ])("answers $name", ({ comments, original, expected }) => {
    expect(keptAnnotationIds(comments, original)).toStrictEqual(expected);
  });
});

describe("editIsSubmittable", () => {
  it.each([
    {
      name: "a comment and no text",
      content: EMPTY,
      comments: commentsOf([BARE]),
      expected: true,
    },
    {
      name: "neither text nor comment",
      content: EMPTY,
      comments: commentsOf([]),
      expected: false,
    },
    {
      name: "no text and no comments shown",
      content: EMPTY,
      comments: null,
      expected: false,
    },
    {
      name: "text alone",
      content: docWith(paragraphOf("hi")),
      comments: commentsOf([]),
      expected: true,
    },
  ])("answers $expected for $name", ({ content, comments, expected }) => {
    expect(editIsSubmittable(content, comments)).toBe(expected);
  });
});
