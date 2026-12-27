import { act } from "@testing-library/react";
import { expect, it } from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  CARDS,
  EMPTY_BOX,
  boxText,
  editWaitingMessage,
  giveBackSandboxMessage,
  openSavedDrafts,
  otherChat,
  PUT_IN,
  typeInto,
  windowAfterSend,
} from "./filled-after-send.fixture";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import type { DraftWindow } from "./filled-after-send.fixture";

const harness = createMirroredDraftDeliveryHarness();

const UNDER_EDIT: ReadonlyArray<{
  readonly under: string;
  readonly open: (sent: DraftWindow) => Promise<Renderer> | Renderer;
  readonly givenBack: string;
}> = [
  {
    under: "the box a send left empty",
    open: ({ renderer }) => renderer,
    givenBack: EMPTY_BOX,
  },
  {
    under: "a box without an entry, in a window opened since",
    open: async ({ main, ledger }) => {
      const opened = await harness.openRenderer(main, ledger, "w2");
      const { drafts } = opened.composer.useComposerDraftStore.getState();
      expect(drafts[chatDraftKey(address)]).toBeUndefined();
      return opened;
    },
    givenBack: EMPTY_BOX,
  },
  {
    under: "a typed draft",
    open: async ({ main, renderer }) => {
      typeInto(renderer, address, PUT_IN);
      await main.flush();
      return renderer;
    },
    givenBack: JSON.stringify([composerDoc(PUT_IN), []]),
  },
];

it.each(
  UNDER_EDIT.flatMap((state) => [
    { ...state, cancelled: "before", recordHere: false },
    { ...state, cancelled: "after", recordHere: true },
  ]),
)(
  "gives back $under when a waiting message's edit is cancelled $cancelled main's record arrives",
  async ({ open, recordHere, givenBack }) => {
    const sent = await windowAfterSend(harness);
    const { main } = sent;
    const renderer = await open(sent);
    const cancelQueueEditMode = await editWaitingMessage(
      renderer,
      "Waiting message",
    );
    if (recordHere) await main.flush();
    expect(boxText(renderer, address)).toContain("Waiting message");

    act(cancelQueueEditMode);
    await main.flush();
    typeInto(renderer, otherChat, "Typed on in the other chat");
    await main.flush();

    expect(boxText(renderer, address)).toBe(givenBack);
  },
);

const CARD_FILLS: ReadonlyArray<{
  readonly text: string;
  readonly fill: (renderer: Renderer) => Promise<void> | void;
}> = [
  {
    text: "a draft carried from another chat",
    fill: async ({ composer }: Renderer) => {
      const { carryComposerDraft } =
        await import("@/lib/drafts/carry-composer-draft");
      const refused = { ...address, chatId: "refused" };
      const drafts = composer.useComposerDraftStore.getState();
      drafts.setSnapshot(refused, composerDoc(PUT_IN), null);
      drafts.restoreBrowserAnnotations(refused, CARDS);
      carryComposerDraft(refused, address);
    },
  },
  {
    text: "a message given back",
    fill: ({ composer }: Renderer) =>
      expect(
        composer.giveBackToComposer(address, composerDoc(PUT_IN), CARDS),
      ).toBe(true),
  },
];

it.each(CARD_FILLS)(
  "after a send, keeps the cards of $text with its text",
  async ({ fill }) => {
    const { main, renderer } = await windowAfterSend(harness);
    await fill(renderer);
    await main.flush();
    typeInto(renderer, otherChat, "Typed on in the other chat");
    await main.flush();
    expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content: composerDoc(PUT_IN),
      browserAnnotations: CARDS,
    });
  },
);

it("keeps text another window typed that this one has not heard of, when a message is given back", async () => {
  const { main, ledger, renderer: sibling } = await windowAfterSend(harness);
  const projections = holdComposerProjections(main, "w2");
  harness.cleanup.push(() => projections.release());
  const renderer = await harness.openRenderer(main, ledger, "w2");
  const savedDrafts = await openSavedDrafts(ledger, harness.cleanup);
  projections.hold();
  typeInto(sibling, address, "Newer text");
  await main.flush();
  expect(boxText(renderer, address)).not.toContain("Newer text");

  expect(
    renderer.composer.giveBackToComposer(address, composerDoc(PUT_IN), []),
  ).toBe(false);
  expect(await giveBackSandboxMessage()).toMatchObject({
    kind: "landing-draft",
  });
  expect(savedDrafts()).toContain(PUT_IN);
  projections.release();
  await main.flush();
  for (const window of [renderer, sibling]) {
    expect(boxText(window, address)).toContain("Newer text");
    expect(boxText(window, address)).not.toContain(PUT_IN);
  }
});

it("announces the next text put in after a restore that threw", async () => {
  const { main, renderer } = await windowAfterSend(harness);
  expect(() =>
    renderer.composer.restoreComposerDraft(
      address,
      () => {
        throw new Error("the restore's write failed");
      },
      null,
    ),
  ).toThrow("the restore's write failed");

  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, composerDoc(PUT_IN), null);
  typeInto(renderer, otherChat, "Typed on in the other chat");
  await main.flush();
  expect(boxText(renderer, address)).toContain(PUT_IN);
});

it("after a message that held only an annotation, keeps the next annotation", async () => {
  const { main, ledger, renderer } = await windowAfterSend(harness);
  const annotate = (annotationId: string) =>
    renderer.composer.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(address, { ...CARDS[0], annotationId });
  const annotationsIn = ({ composer }: Renderer) =>
    composer
      .readComposerDraftSnapshot(address)
      .browserAnnotations.map(({ annotationId }) => annotationId);
  annotate("sent");
  await main.flush();
  await renderer.mirror.submitComposerDraft(address);
  await main.flush();
  expect(annotationsIn(renderer)).toEqual([]);

  annotate("next");
  typeInto(renderer, otherChat, "Typed on in the other chat");
  await main.flush();

  expect(annotationsIn(renderer)).toEqual(["next"]);
  const reopened = await harness.openRenderer(main, ledger, "w2");
  expect(annotationsIn(reopened)).toEqual(["next"]);
});
