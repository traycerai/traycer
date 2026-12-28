import { expect, it } from "vitest";
import {
  address,
  composerDoc,
  target,
} from "./mirrored-draft-delivery-test-support";
import {
  draftOf,
  WAITING,
  setupHeldDraftWindows,
} from "./held-composer-draft-windows.fixture";

const openTwoWindows = setupHeldDraftWindows();

it.each([
  { has: "no draft", saved: null },
  { has: "a draft", saved: "saved before" },
])(
  "is not sent by the window that has the chat open: it has $has",
  async ({ saved }) => {
    const { openWaiting, open, settle, sent } = await openTwoWindows(saved);
    const before = sent();
    const { window, held } = await openWaiting("w2");
    const shown = draftOf(window);
    held.holdComposerDraft(
      address,
      { ...WAITING, selection: null },
      shown.content,
    );
    await settle();
    expect(sent()).toEqual(before);
    expect(draftOf(open).content).toEqual(shown.content);
    expect(draftOf(window)).toEqual(shown);

    window.mirror.bindComposerDraftHost(address, target.hostId);
    expect(held.storeHeldComposerDraft(address, target.hostId)).toBe(true);
    await settle();
    expect(sent()).toEqual([...before, WAITING.content]);
    expect(draftOf(open).content).toEqual(WAITING.content);
  },
  20_000,
);

it("stays under the draft the other window goes on writing", async () => {
  const { openWaiting, open, settle } = await openTwoWindows("saved before");
  const { window, held } = await openWaiting("w2");
  const shown = draftOf(window).content;
  held.holdComposerDraft(address, { ...WAITING, selection: null }, shown);
  open.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, composerDoc("written in the other"), null);
  open.composer.recordComposerAuthoredEdit(address);
  await settle();

  window.mirror.bindComposerDraftHost(address, target.hostId);
  expect(held.storeHeldComposerDraft(address, target.hostId)).toBe(false);
  await settle();

  const both = {
    type: "doc",
    content: [
      ...composerDoc("written in the other").content,
      ...WAITING.content.content,
    ],
  };
  expect(draftOf(window).content).toEqual(both);
  expect(draftOf(open).content).toEqual(both);
}, 20_000);

it("is there in the window that opens the chat next, and is stored once", async () => {
  const { openWaiting, settle, sent } = await openTwoWindows(null);
  const second = await openWaiting("w2");
  const nothing = draftOf(second.window).content;
  second.held.holdComposerDraft(
    address,
    { ...WAITING, selection: null },
    nothing,
  );
  const third = await openWaiting("w3");
  expect(third.held.openHeldComposerDraft(address)?.content).toEqual(
    WAITING.content,
  );

  third.window.mirror.bindComposerDraftHost(address, target.hostId);
  third.held.storeHeldComposerDraft(address, target.hostId);
  await settle();
  expect(sent()).toEqual([WAITING.content]);

  // The second window had not gone: its text was taken over, and goes on.
  const more = composerDoc("written while waiting, and more");
  second.held.holdComposerDraft(
    address,
    { content: more, selection: null },
    nothing,
  );
  second.window.mirror.bindComposerDraftHost(address, target.hostId);
  second.held.storeHeldComposerDraft(address, target.hostId);
  await settle();
  expect(draftOf(second.window).content).toEqual(more);
  expect(sent()).toEqual([WAITING.content, more]);
}, 20_000);

it("goes with a clear made in the other window, and does not come back", async () => {
  const { main, openWaiting } = await openTwoWindows(null);
  const { window, held } = await openWaiting("w2");
  const nothing = draftOf(window).content;
  held.holdComposerDraft(address, { ...WAITING, selection: null }, nothing);

  await main.service.clear({ requestId: "clear" });

  expect(held.heldComposerDraft(address)).toBeNull();
  const next = await openWaiting("w3");
  expect(next.held.openHeldComposerDraft(address)).toBeNull();
}, 20_000);
