import { beforeEach, describe, expect, it } from "vitest";
import { resolveAnnotationImageAtoms } from "@/lib/composer/annotation-image-atoms";
import {
  beginMessageEdit,
  editIsSubmittable,
  keptAnnotationIds,
  withKeptCommentPictures,
  type EditedMessageComments,
} from "@/lib/composer/edited-message-comments";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { putAndEnd } from "./ended-image-writes";
import {
  commentRecord,
  docWith,
  imageNode,
  paragraphOf,
  pictureOf,
} from "./edited-message-comment-fixtures";
import { installFreshIndexedDb } from "./fake-idb";

const ONE = commentRecord("one", "a".repeat(64));
const TWO = commentRecord("two", "b".repeat(64));
const BARE = commentRecord("bare", null);

const PICTURE_ONE = pictureOf(ONE);
const PICTURE_TWO = pictureOf(TWO);
const OWN = imageNode("own", "c".repeat(64));

const EMPTY = docWith({ type: "paragraph" });

function commentsOf(
  kept: EditedMessageComments["kept"],
): EditedMessageComments {
  return { kept, pictures: new Map() };
}

describe("beginMessageEdit", () => {
  beforeEach(() => {
    installFreshIndexedDb();
  });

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
    const again = commentRecord("again", "a".repeat(64));

    const { comments } = beginMessageEdit(
      docWith(PICTURE_ONE, pictureOf(again)),
      [ONE, again],
    );

    expect(comments?.pictures).toStrictEqual(
      new Map([
        ["one", PICTURE_ONE],
        ["again", pictureOf(again)],
      ]),
    );
  });

  it("does not give a comment the picture of another with the same bytes", () => {
    const twin = commentRecord("twin", "a".repeat(64));
    const { content, comments } = beginMessageEdit(
      docWith(paragraphOf("hi"), PICTURE_ONE),
      [ONE, twin],
    );
    if (comments === null) throw new Error("expected comments");

    expect(comments.pictures).toStrictEqual(new Map([["one", PICTURE_ONE]]));
    expect(
      withKeptCommentPictures(content, { ...comments, kept: [ONE] }),
    ).toStrictEqual(docWith(paragraphOf("hi"), PICTURE_ONE));
    expect(
      withKeptCommentPictures(content, { ...comments, kept: [twin] }),
    ).toStrictEqual(docWith(paragraphOf("hi")));
  });

  const OWN_COPY = imageNode("my-own-copy", "a".repeat(64));

  it.each([
    {
      where: "after the comment's picture",
      sent: docWith(paragraphOf("hi"), PICTURE_ONE, OWN_COPY),
    },
    {
      where: "after the comment's picture was taken out",
      sent: docWith(paragraphOf("hi"), OWN_COPY),
    },
  ])("keeps the person's own copy of the bytes $where", ({ sent }) => {
    const { content, comments } = beginMessageEdit(sent, [ONE]);
    if (comments === null) throw new Error("expected comments");

    expect(content).toStrictEqual(docWith(paragraphOf("hi"), OWN_COPY));
    expect(
      withKeptCommentPictures(content, { ...comments, kept: [] }),
    ).toStrictEqual(content);
  });

  it("takes exactly the picture a send attached, and no copy of its bytes", async () => {
    const hash = await putAndEnd(
      startImageWrite(),
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
    );
    const record = commentRecord("sent", hash);
    const atoms = await resolveAnnotationImageAtoms([record]);
    if (atoms === null || atoms === "timed-out") {
      throw new Error("expected the comment's picture");
    }
    const typed = docWith(paragraphOf("hi"), imageNode("my-own-copy", hash));
    const sent = appendImageAttachmentAtoms(
      buildSubmittedChatJSONContent(typed, null),
      atoms,
    );

    const { content, comments } = beginMessageEdit(sent, [record]);

    expect(content).toStrictEqual(buildSubmittedChatJSONContent(typed, null));
    expect(withKeptCommentPictures(content, comments)).toStrictEqual(sent);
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
