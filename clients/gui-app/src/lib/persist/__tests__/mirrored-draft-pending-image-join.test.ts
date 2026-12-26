import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it } from "vitest";
import { editorNodeSize } from "@/components/chat/composer/draft-with-box-below";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  holdComposerProjections,
  publishDraftProjection,
  savedComposerState,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const lines = (...texts: readonly string[]): JsonContent => ({
  type: "doc",
  content: texts.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

const paragraphOf = (content: ReadonlyArray<JsonContent>): JsonContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [...content] }],
});

const pendingImage = (id: string, b64content: string): JsonContent => ({
  type: "imageAttachment",
  attrs: {
    id,
    fileName: `${id}.png`,
    mimeType: "image/png",
    size: 8,
    b64content,
    hash: null,
  },
});

const plain = (doc: JsonContent): string =>
  (doc.content ?? [])
    .map((p) => (p.content ?? []).map((n) => n.text ?? "").join(""))
    .join("\n");

const shownIn = (window: Renderer): JsonContent =>
  window.composer.readComposerDraftSnapshot(address).content;

function paragraphChildren(doc: JsonContent): ReadonlyArray<JsonContent> {
  return doc.content?.flatMap((block) => block.content ?? []) ?? [];
}

function textAroundImage(
  doc: JsonContent,
  id: string,
): { readonly before: string; readonly after: string } {
  const children = paragraphChildren(doc);
  const index = children.findIndex(
    (node) => node.type === "imageAttachment" && node.attrs?.id === id,
  );
  if (index === -1) {
    throw new Error(`Expected imageAttachment ${id} in document`);
  }
  const joinText = (nodes: ReadonlyArray<JsonContent>): string =>
    nodes.map((node) => node.text ?? "").join("");
  return {
    before: joinText(children.slice(0, index)),
    after: joinText(children.slice(index + 1)),
  };
}

function completePendingImageUpload(
  doc: JsonContent,
  id: string,
  hash: string,
): JsonContent {
  const replaceNode = (node: JsonContent): JsonContent => {
    if (
      node.type === "imageAttachment" &&
      node.attrs !== undefined &&
      node.attrs.id === id
    ) {
      const { b64content: _b64, ...rest } = node.attrs;
      return {
        ...node,
        attrs: {
          ...rest,
          b64content: null,
          hash,
        },
      };
    }
    if (node.content === undefined) return node;
    return {
      ...node,
      content: node.content.map(replaceNode),
    };
  };
  return replaceNode(doc);
}

function typeInWindowWithSelection(
  window: Renderer,
  before: JsonContent | undefined,
  next: JsonContent,
  selection: DraftSelection | null,
): void {
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, next, selection);
  window.composer.recordComposerTransaction(address, () => before);
}

function typeInWindowFrom(
  window: Renderer,
  before: JsonContent | undefined,
  next: JsonContent,
): void {
  typeInWindowWithSelection(window, before, next, null);
}

async function setupTwoWindows(initial: JsonContent | null) {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const connect = async (window: Renderer) => {
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const mirrored = mirrorComputer(window.mirror, computer);
    await mirrored.listed;
    window.mirror.bindComposerDraftHost(address, target.hostId);
    return mirrored;
  };
  const first = await connect(one);
  const save = async ({ session }: typeof first): Promise<void> => {
    await main.flush();
    await session.refresh();
    await session.flush(null);
    await main.flush();
  };
  if (initial !== null) {
    typeInWindowFrom(one, undefined, initial);
    await save(first);
  }
  const heldW2 = holdComposerProjections(main, "w2");
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connect(two);
  return {
    main,
    ledger,
    computer,
    one,
    two,
    first,
    second,
    heldW2,
    saveOne: () => save(first),
    saveTwo: () => save(second),
  };
}

it("keeps a pending image next to surrounding text when typing on behind another window's save, never persists b64content, and completes upload once", async () => {
  const { main, computer, one, two, heldW2, saveOne, saveTwo } =
    await setupTwoWindows(lines("hello"));
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  const bWithImage = paragraphOf([
    { type: "text", text: "hello " },
    pendingImg,
  ]);
  typeInWindowFrom(two, lines("hello"), bWithImage);
  await main.flush();
  expect(collectImageAtoms(shownIn(two))).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);

  typeInWindowFrom(one, lines("hello"), lines("dear hello"));
  await saveOne();

  const bTypedMore = paragraphOf([
    { type: "text", text: "hello " },
    pendingImg,
    { type: "text", text: " world" },
  ]);
  typeInWindowFrom(two, bWithImage, bTypedMore);
  heldW2.release();
  await main.flush();

  const joinedDoc = shownIn(two);
  const around = textAroundImage(joinedDoc, "pending-img-1");
  expect(around.before).toContain("dear hello");
  expect(around.after).toContain("world");
  expect(collectImageAtoms(joinedDoc)).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);

  const savedOnDisk = await savedComposerState(main);
  expect(JSON.stringify(savedOnDisk)).not.toContain("b64content");
  expect(JSON.stringify(savedOnDisk)).not.toContain("iVBORw0KGgo=");
  expect(JSON.stringify([...computer.rows.values()])).not.toContain(
    "iVBORw0KGgo=",
  );

  const hash = "a".repeat(64);
  const uploadedDoc = completePendingImageUpload(
    joinedDoc,
    "pending-img-1",
    hash,
  );
  typeInWindowFrom(two, joinedDoc, uploadedDoc);
  await saveTwo();

  expect(collectImageAtoms(shownIn(two))).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: null,
      hash,
    }),
  ]);
  const aroundAfterUpload = textAroundImage(shownIn(two), "pending-img-1");
  expect(aroundAfterUpload.before).toContain("dear hello");
  expect(aroundAfterUpload.after).toContain("world");
});

it("keeps a pending image pasted after hello when another window saves hello world while projection is held", async () => {
  const { main, one, two, heldW2, saveOne } = await setupTwoWindows(
    lines("hello"),
  );
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  typeInWindowFrom(one, lines("hello"), lines("hello world"));
  await saveOne();
  expect(heldW2.count()).toBeGreaterThan(0);
  expect(plain(shownIn(two))).toBe("hello");

  const bWithImage = paragraphOf([{ type: "text", text: "hello" }, pendingImg]);
  typeInWindowFrom(two, lines("hello"), bWithImage);
  heldW2.release();
  await main.flush();

  const joinedDoc = shownIn(two);
  expect(collectImageAtoms(joinedDoc)).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);
  const around = textAroundImage(joinedDoc, "pending-img-1");
  expect(around.before).toContain("hello");
  expect(around.after).toContain("world");
});

it("moves a pending image to the end when another window replaces its surrounding text completely, and completes upload once", async () => {
  const { main, one, two, heldW2, saveOne, saveTwo } = await setupTwoWindows(
    lines("hello"),
  );
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  const bWithImage = paragraphOf([
    { type: "text", text: "hello " },
    pendingImg,
  ]);
  typeInWindowFrom(two, lines("hello"), bWithImage);
  await main.flush();

  typeInWindowFrom(one, shownIn(one), lines("goodbye mars"));
  await saveOne();

  heldW2.release();
  await main.flush();

  const joinedDoc = shownIn(two);
  expect(plain(joinedDoc)).not.toContain("hello");
  expect(textAroundImage(joinedDoc, "pending-img-1")).toEqual({
    before: "goodbye mars",
    after: "",
  });
  expect(collectImageAtoms(joinedDoc)).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);

  const hash = "b".repeat(64);
  const uploadedDoc = completePendingImageUpload(
    joinedDoc,
    "pending-img-1",
    hash,
  );
  typeInWindowFrom(two, joinedDoc, uploadedDoc);
  await saveTwo();

  expect(collectImageAtoms(shownIn(two))).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: null,
      hash,
    }),
  ]);
  expect(textAroundImage(shownIn(two), "pending-img-1")).toEqual({
    before: "goodbye mars",
    after: "",
  });
});

it("preserves order of multiple pending images and keeps marks on formatted text across a cross-window join", async () => {
  const initialFormatted = paragraphOf([
    { type: "text", text: "alpha middle", marks: [{ type: "bold" }] },
    { type: "text", text: " beta", marks: [{ type: "italic" }] },
  ]);
  const { main, one, two, heldW2, saveOne } =
    await setupTwoWindows(initialFormatted);
  const img1 = pendingImage("pending-img-1", "iVBORw0KGgo=");
  const img2 = pendingImage("pending-img-2", "R0lGODlhAQAB");
  heldW2.hold();

  const bWithImages = paragraphOf([
    { type: "text", text: "alpha ", marks: [{ type: "bold" }] },
    img1,
    { type: "text", text: "middle", marks: [{ type: "bold" }] },
    img2,
    { type: "text", text: " beta", marks: [{ type: "italic" }] },
  ]);
  typeInWindowFrom(two, initialFormatted, bWithImages);
  await main.flush();

  const aEditedFormatted = paragraphOf([
    { type: "text", text: "intro ", marks: [{ type: "code" }] },
    { type: "text", text: "alpha middle", marks: [{ type: "bold" }] },
    { type: "text", text: " beta", marks: [{ type: "italic" }] },
  ]);
  typeInWindowFrom(one, initialFormatted, aEditedFormatted);
  await saveOne();

  const bTypedMore = paragraphOf([
    { type: "text", text: "alpha ", marks: [{ type: "bold" }] },
    img1,
    { type: "text", text: "middle", marks: [{ type: "bold" }] },
    img2,
    { type: "text", text: " beta!", marks: [{ type: "italic" }] },
  ]);
  typeInWindowFrom(two, bWithImages, bTypedMore);
  heldW2.release();
  await main.flush();

  const joinedDoc = shownIn(two);
  expect(collectImageAtoms(joinedDoc).map((atom) => atom.id)).toEqual([
    "pending-img-1",
    "pending-img-2",
  ]);
  const aroundImg1 = textAroundImage(joinedDoc, "pending-img-1");
  expect(aroundImg1.before).toContain("intro alpha");
  expect(aroundImg1.after).toContain("middle");
  const aroundImg2 = textAroundImage(joinedDoc, "pending-img-2");
  expect(aroundImg2.before).toContain("middle");
  expect(aroundImg2.after).toContain("beta!");

  const textNodes = paragraphChildren(joinedDoc).filter(
    (node) => node.type === "text",
  );
  const marksFor = (fragment: string) =>
    textNodes.find((node) => node.text?.includes(fragment))?.marks;
  expect(marksFor("intro")).toEqual([{ type: "code" }]);
  expect(marksFor("alpha")).toEqual([{ type: "bold" }]);
  expect(marksFor("middle")).toEqual([{ type: "bold" }]);
  expect(marksFor("beta")).toEqual([{ type: "italic" }]);
});

it("does not bring a sent pending image back after Send when projections flush or post-Send edits arrive", async () => {
  const { main, ledger, two, heldW2 } = await setupTwoWindows(lines("hello"));
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  const bWithImage = paragraphOf([
    { type: "text", text: "hello " },
    pendingImg,
  ]);
  typeInWindowFrom(two, lines("hello"), bWithImage);
  await main.flush();
  expect(heldW2.count()).toBeGreaterThan(0);

  const messageId = dispatchCaptured(two);
  two.composer.detachComposerDraftAfterDispatch(address);
  expect(collectImageAtoms(shownIn(two))).toEqual([]);

  heldW2.release();
  await main.flush();
  expect(collectImageAtoms(shownIn(two))).toEqual([]);

  two.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
      worktreeIntent: null,
    },
  });
  await publishDraftProjection(harness, main, ledger, "w3");
  await main.flush();
  expect(collectImageAtoms(shownIn(two))).toEqual([]);

  typeInWindowFrom(two, EMPTY_DOC, lines("post-send note"));
  await main.flush();
  expect(collectImageAtoms(shownIn(two))).toEqual([]);
  expect(plain(shownIn(two))).toBe("post-send note");
});

it("keeps an unsent pending image pasted in window 2 across window 1 sending hello and finishes upload once", async () => {
  const { main, one, two, heldW2, saveTwo } = await setupTwoWindows(
    lines("hello"),
  );
  const pendingImg2 = pendingImage("pending-img-2", "iVBORw0KGgo=");
  heldW2.hold();

  const bWithImage = paragraphOf([
    { type: "text", text: "hello" },
    pendingImg2,
  ]);
  typeInWindowFrom(two, lines("hello"), bWithImage);
  await main.flush();

  expect(plain(shownIn(one))).toBe("hello");
  expect(collectImageAtoms(shownIn(one))).toEqual([]);

  const messageId = dispatchCaptured(one);
  one.composer.detachComposerDraftAfterDispatch(address);
  one.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
      worktreeIntent: null,
    },
  });
  await main.flush();
  expect(heldW2.count()).toBeGreaterThan(0);
  expect(plain(shownIn(two))).toBe("hello");

  heldW2.release();
  await main.flush();

  const afterSend = shownIn(two);
  expect(plain(afterSend)).not.toContain("hello");
  expect(collectImageAtoms(afterSend)).toEqual([
    expect.objectContaining({
      id: "pending-img-2",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);
  expect(textAroundImage(afterSend, "pending-img-2")).toEqual({
    before: "",
    after: "",
  });

  const hash = "c".repeat(64);
  const uploadedDoc = completePendingImageUpload(
    afterSend,
    "pending-img-2",
    hash,
  );
  typeInWindowFrom(two, afterSend, uploadedDoc);
  await saveTwo();

  expect(collectImageAtoms(shownIn(two))).toEqual([
    expect.objectContaining({
      id: "pending-img-2",
      b64content: null,
      hash,
    }),
  ]);
});

it("shifts a caret at the end of the last paragraph behind a pending image appended to the end", async () => {
  const { main, one, two, heldW2, saveOne } = await setupTwoWindows(
    lines("hello"),
  );
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  const bWithImage = paragraphOf([
    { type: "text", text: "hello " },
    pendingImg,
  ]);
  typeInWindowWithSelection(two, lines("hello"), bWithImage, {
    from: 8,
    to: 8,
  });
  await main.flush();

  const replacement = lines("goodbye mars");
  const totalDocContentSize = (replacement.content ?? []).reduce(
    (sum, block) => sum + editorNodeSize(block),
    0,
  );
  const endOfParagraph = totalDocContentSize - 1;
  typeInWindowWithSelection(one, shownIn(one), replacement, {
    from: endOfParagraph,
    to: endOfParagraph,
  });
  await saveOne();
  expect(heldW2.count()).toBeGreaterThan(0);

  while (heldW2.count() > 0 && plain(shownIn(two)) !== "goodbye mars") {
    heldW2.deliver(1);
  }
  expect(textAroundImage(shownIn(two), "pending-img-1")).toEqual({
    before: "goodbye mars",
    after: "",
  });
  const afterImage = endOfParagraph + editorNodeSize(pendingImg);
  expect(two.composer.readComposerDraftSnapshot(address).selection).toEqual({
    from: afterImage,
    to: afterImage,
  });

  heldW2.release();
  await main.flush();
  expect(two.composer.readComposerDraftSnapshot(address).selection).toEqual({
    from: afterImage,
    to: afterImage,
  });
});

it("keeps a pending image pasted inside a word in place across a join and completes upload once", async () => {
  const { main, one, two, heldW2, saveOne, saveTwo } = await setupTwoWindows(
    lines("before"),
  );
  const pendingImg = pendingImage("pending-img-1", "iVBORw0KGgo=");
  heldW2.hold();

  typeInWindowFrom(one, lines("before"), lines("before!"));
  await saveOne();
  expect(heldW2.count()).toBeGreaterThan(0);
  expect(plain(shownIn(two))).toBe("before");

  const bWithImage = paragraphOf([
    { type: "text", text: "be" },
    pendingImg,
    { type: "text", text: "fore" },
  ]);
  typeInWindowFrom(two, lines("before"), bWithImage);
  heldW2.release();
  await main.flush();

  const joinedDoc = shownIn(two);
  expect(textAroundImage(joinedDoc, "pending-img-1")).toEqual({
    before: "be",
    after: "fore!",
  });
  expect(collectImageAtoms(joinedDoc)).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: "iVBORw0KGgo=",
      hash: null,
    }),
  ]);

  const hash = "d".repeat(64);
  const uploadedDoc = completePendingImageUpload(
    joinedDoc,
    "pending-img-1",
    hash,
  );
  typeInWindowFrom(two, joinedDoc, uploadedDoc);
  await saveTwo();

  expect(collectImageAtoms(shownIn(two))).toEqual([
    expect.objectContaining({
      id: "pending-img-1",
      b64content: null,
      hash,
    }),
  ]);
  expect(textAroundImage(shownIn(two), "pending-img-1")).toEqual({
    before: "be",
    after: "fore!",
  });
});
