/**
 * Two windows of the desktop app on one chat: what is written in the one whose
 * computer still asks for access is not in the chat's draft, which the other
 * window saves to that computer.
 */
import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  computerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();
const WAITING = { content: composerDoc("written while waiting") };

const draftOf = (window: Renderer) =>
  window.composer.readComposerDraftSnapshot(address);

/** Window one has the chat open, with `saved` as its draft, and window two waits. */
async function openTwoWindows(saved: string | null) {
  installFreshIndexedDb();
  const { main, ledger, renderer: open } = await harness.start();
  const computer = computerDrafts(target.hostId, target.accountId);
  const { session, listed } = mirrorComputer(open.mirror, computer);
  await listed;
  open.mirror.bindComposerDraftHost(address, target.hostId);
  if (saved !== null) {
    open.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, composerDoc(saved), null);
    open.composer.recordComposerAuthoredEdit(address);
    await session.flush(null);
    await main.flush();
  }
  const openWaiting = async (windowId: string) => {
    const window = await harness.openRendererBeforeSnapshot(
      main,
      ledger,
      windowId,
      null,
    );
    await mirrorComputer(window.mirror, computer).listed;
    // This window's own instance: each window is opened over fresh modules.
    const held = await import("@/stores/composer/held-composer-draft");
    return { window, held };
  };
  return {
    main,
    open,
    openWaiting,
    /** Everything any window has to say reaches the computer. */
    settle: async (): Promise<void> => {
      await main.flush();
      await session.refresh();
      await session.flush(null);
      await main.flush();
    },
    /** The texts the computer was sent, once each: every window sends a draft. */
    sent: (): readonly JsonContent[] => {
      const texts = new Map<string, JsonContent>();
      for (const write of computer.upserts) {
        if (write.kind !== "chat-composer")
          throw new Error("expected a chat's draft");
        const { content } = write.portable;
        texts.set(JSON.stringify(content), content);
      }
      return [...texts.values()];
    },
  };
}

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

it.each([
  { made: "left it as it was", now: "written while waiting" },
  { made: "wrote it anew", now: "written anew" },
  { made: "erased it", now: null },
])(
  "is what the window that took it over made of it, where the first one is let in first: it $made",
  async ({ now }) => {
    const { openWaiting, settle, sent } = await openTwoWindows(null);
    const second = await openWaiting("w2");
    const nothing = draftOf(second.window).content;
    second.held.holdComposerDraft(
      address,
      { ...WAITING, selection: null },
      nothing,
    );
    const third = await openWaiting("w3");
    third.held.openHeldComposerDraft(address);
    const latest = now === null ? nothing : composerDoc(now);
    third.held.holdComposerDraft(
      address,
      { content: latest, selection: null },
      nothing,
    );

    expect(second.held.openHeldComposerDraft(address)?.content).toEqual(latest);
    second.window.mirror.bindComposerDraftHost(address, target.hostId);
    second.held.storeHeldComposerDraft(address, target.hostId);
    await settle();
    expect(draftOf(second.window).content).toEqual(latest);
    expect(sent()).toEqual(now === null ? [] : [latest]);

    third.window.mirror.bindComposerDraftHost(address, target.hostId);
    expect(third.held.storeHeldComposerDraft(address, target.hostId)).toBe(
      false,
    );
    await settle();
    expect(sent()).toEqual(now === null ? [] : [latest]);
  },
  20_000,
);

it.each([
  { made: "left it as it was", held: null, anew: [] },
  { made: "set the caret in it", held: "written while waiting", anew: [] },
  { made: "wrote it anew", held: "written anew", anew: ["written anew"] },
])(
  "keeps what the first window writes on after another took it over and $made",
  async ({ held, anew }) => {
    const { openWaiting, settle, sent } = await openTwoWindows(null);
    const second = await openWaiting("w2");
    const nothing = draftOf(second.window).content;
    const hold = (window: typeof second, text: string): void =>
      window.held.holdComposerDraft(
        address,
        { content: composerDoc(text), selection: null },
        nothing,
      );
    hold(second, "written while waiting");
    const third = await openWaiting("w3");
    third.held.openHeldComposerDraft(address);
    hold(second, "written while waiting, and more");
    if (held !== null) hold(third, held);

    second.held.openHeldComposerDraft(address);
    second.window.mirror.bindComposerDraftHost(address, target.hostId);
    second.held.storeHeldComposerDraft(address, target.hostId);
    await settle();
    expect(sent()).toEqual([
      {
        type: "doc",
        content: ["written while waiting, and more", ...anew].flatMap(
          (text) => composerDoc(text).content,
        ),
      },
    ]);
  },
  20_000,
);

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
