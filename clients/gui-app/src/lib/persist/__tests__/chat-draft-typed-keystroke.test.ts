import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, expect, it, vi } from "vitest";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  mountEchoHost,
  identity,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";

vi.mock("@/lib/composer/strip-base64-image-nodes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/composer/strip-base64-image-nodes")
    >();
  return {
    ...actual,
    stripBase64ImageNodesWithSelection: vi.fn(
      actual.stripBase64ImageNodesWithSelection,
    ),
  };
});

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const TYPING_WINDOW = "w2";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

/**
 * Main's publishes of the composer record to one window, held once armed and
 * delivered when the test says: main's answer to an earlier keystroke
 * arriving late, whether or not a write reply exists.
 */
class HeldComposerPublishes {
  private armed = false;
  private readonly held: Array<() => void> = [];
  private readonly waiters: Array<() => void> = [];

  park(bridge: DesktopStateTestBridge): void {
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (
        this.armed &&
        change.kind === "record" &&
        change.id.key === COMPOSER_KEY
      ) {
        this.held.push(() => receive(change));
        for (const waiter of this.waiters.splice(0)) waiter();
        return;
      }
      receive(change);
    };
  }

  /** Holds every publish from now on. */
  arm(): void {
    this.armed = true;
  }

  /** Resolves once a publish has been held. */
  nextHeld(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  release(): void {
    this.armed = false;
    for (const deliver of this.held.splice(0)) deliver();
  }
}

afterEach(() => {
  cleanup();
});

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** Main's saved composer record, once main has written what it holds. */
async function savedComposerRecord(
  main: DesktopStateTestMain,
): Promise<string> {
  await main.flush();
  return readFile(join(main.directory, "composer-drafts-by-task.json"), "utf8");
}

/**
 * Opens the typing window over `main`, counting its composer record writes
 * and the authored edits it sends, with main's composer publishes to it held
 * when a test arms `publishes`.
 */
async function openTypingWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
  const composerWrites: string[] = [];
  const publishes = new HeldComposerPublishes();
  const openWindow = main.openWindow.bind(main);
  vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
    const bridge = openWindow(windowId);
    if (windowId === TYPING_WINDOW) publishes.park(bridge);
    const setItem = bridge.setItem.bind(bridge);
    bridge.setItem = (request) => {
      if (request.id.key === COMPOSER_KEY) composerWrites.push(windowId);
      return setItem(request);
    };
    return bridge;
  });
  const renderer = await openRenderer(main, ledger, TYPING_WINDOW);
  const calls = vi.spyOn(renderer.landingSends, "call");
  const authoredEdits = () =>
    calls.mock.calls.filter(
      ([request]) =>
        request.kind === "author-draft" ||
        request.kind === "author-composer-draft",
    ).length;
  await main.flush();
  composerWrites.length = 0;
  return { renderer, composerWrites, authoredEdits, publishes, calls };
}

async function openAuthedTypingWindow() {
  const opened = await openChatWithMainAuth(harness);
  return {
    ...opened,
    ...(await openTypingWindow(opened.main, opened.ledger)),
  };
}

/** The real chat composer editor and draft hook, over `renderer`'s store. */
async function mountComposer(renderer: Renderer) {
  const { ComposerDraftEditorHarness } =
    await import("@/components/chat/composer/__tests__/composer-draft-test-support");
  const editorRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const ready = Promise.withResolvers<void>();
  const { container } = render(
    createElement(ComposerDraftEditorHarness, {
      chatId: identity.chatId,
      epicId: identity.epicId,
      hostId: identity.hostId,
      editorRef,
      selectionRef: { current: null },
      isActive: false,
      onReady: ready.resolve,
    }),
  );
  await ready.promise;
  const input = container.querySelector<HTMLElement>("[contenteditable]");
  if (input === null) throw new Error("editor view missing");
  const { view } = editorOf(input);
  const handle = editorRef.current;
  if (handle === null) throw new Error("editor handle missing");
  return {
    handle,
    /** One typed input, as the editor's own input handler receives it. */
    type: (text: string) => {
      act(() => {
        const { from, to } = view.state.selection;
        const insert = () => view.state.tr.insertText(text);
        const handled = view.someProp("handleTextInput", (handler) =>
          handler(view, from, to, text, insert),
        );
        if (!handled) view.dispatch(insert());
      });
    },
    row: () => renderer.composer.readComposerDraftSnapshot(address),
  };
}

it("sends one authored edit and a record write for a typed character, and main keeps the typed row under the window's stamp", async () => {
  const { main, renderer, composerWrites, authoredEdits } =
    await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);

  composer.type("typed");

  expect(authoredEdits()).toBe(1);
  expect(composerWrites).not.toEqual([]);
  const row = composer.row();
  expect(row.draftEditId).toEqual(expect.any(String));
  expect(JSON.stringify(row.content)).toContain("typed");
  const saved = await savedComposerRecord(main);
  expect(saved).toContain("typed");
  expect(saved).toContain(String(row.draftEditId));
});

it("can use the first typed ID during a ledger hold even before its retirement notice arrives", async () => {
  const { main, ledger, renderer, authoredEdits } =
    await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("unreadable ledger");
  });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    ledger.hold(TYPING_WINDOW);
    composer.type("first");
    expect(authoredEdits()).toBe(1);
    const { draftId, draftEditId } = composer.row();
    if (draftId === null) throw new Error("expected first ID");
    expect(draftEditId).toEqual(expect.any(String));
    expect(ledger.store.retiredState(draftId)).toBe("live");
    expect(
      renderer.port.desktopLandingDraftPresentation(draftId, undefined),
    ).toBe("allowed");
    expect(
      renderer.port.desktopLandingDraftPresentation("unseen", undefined),
    ).toBe("unavailable");
  } finally {
    read.mockRestore();
    ledger.deliver(TYPING_WINDOW);
    ledger.store.load();
  }
  expect(await savedComposerRecord(main)).toContain("first");
});

it("mirrors the final edit after main accepts it but its reply is lost", async () => {
  const { main, ledger, renderer, calls } = await openAuthedTypingWindow();
  const host = mountEchoHost(renderer, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  const composer = await mountComposer(renderer);
  composer.type("a");
  await act(() => host.session.flush(null));
  await main.flush();
  const checks = () =>
    calls.mock.calls.filter(([request]) => request.kind === "check-draft")
      .length;
  composer.type("x");
  calls.mockClear();
  await act(() => host.session.flush(null));
  const confirmed = checks();
  await main.flush();
  ledger.loseNextReply(TYPING_WINDOW, "author-composer-draft");
  composer.type("b");
  calls.mockClear();
  const pass = host.session.flush(null);
  const immediate = calls.mock.calls.map(([request]) => request.kind);
  await act(() => pass);
  expect(immediate).not.toContain("check-draft");
  expect(checks()).toBe(confirmed);
  expect(host.upserts.at(-1)).toMatchObject({
    draftId: composer.row().draftId,
    portable: { content: typed("axb") },
  });
});

it("keeps the fork of a persisted replica in main and mirrors it under the new ID", async () => {
  const { main, renderer, authoredEdits } = await openAuthedTypingWindow();
  const host = mountEchoHost(renderer, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  const ancestor = "replica-at-b";
  expect(
    renderer.composer.applyComposerHostDocument({
      draftId: ancestor,
      kind: "chat-composer",
      target: { ...address, blockId: null },
      revision: 2,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-b",
      origin: "replica",
      adoption: { state: "adopted", hostId: "host-b" },
      publication: {
        status: "current",
        lastPublishedAt: 1,
        publishedRevision: 2,
        halted: null,
      },
      portable: {
        content: typed("original"),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    }),
  ).toBe(true);
  expect(await savedComposerRecord(main)).toContain(ancestor);
  const composer = await mountComposer(renderer);
  composer.type("forked");
  const row = composer.row();
  expect(authoredEdits()).toBe(1);
  expect(row.draftId).not.toBe(ancestor);
  expect(row.draftEditId).toEqual(expect.any(String));
  expect(row.supersedes).toBe(ancestor);
  const saved = await savedComposerRecord(main);
  expect(saved).toContain(String(row.draftId));
  expect(saved).toContain(String(row.draftEditId));
  expect(saved).toContain("forked");
  await act(() => host.session.flush(null));
  expect(host.upserts).toMatchObject([
    {
      draftId: row.draftId,
      supersedes: ancestor,
      portable: { content: row.content },
    },
  ]);
});

it("keeps the typed content when the window closes right after the keystroke", async () => {
  const { main, ledger, renderer } = await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);

  composer.type("typed before the crash");
  main.closeWindow(TYPING_WINDOW);
  await main.flush();

  const replacement = await openRenderer(main, ledger, "w3");
  expect(
    JSON.stringify(
      replacement.composer.readComposerDraftSnapshot(address).content,
    ),
  ).toContain("typed before the crash");
});

it.each(["admitted", "refused"])(
  "serializes the same rows for a %s keystroke whether the window holds 1 or 41 other drafts",
  async (outcome) => {
    const { main, renderer } = await openAuthedTypingWindow();
    if (outcome === "refused") main.setSignedOut();
    const composer = await mountComposer(renderer);
    const store = renderer.composer.useComposerDraftStore.getState();
    const { stripBase64ImageNodesWithSelection } =
      await import("@/lib/composer/strip-base64-image-nodes");
    const serialized = vi.mocked(stripBase64ImageNodesWithSelection);
    let otherDrafts = 0;
    async function addOtherDraftsTo(total: number) {
      for (; otherDrafts < total; otherDrafts += 1)
        store.setSnapshot(
          { epicId: address.epicId, chatId: `other-${otherDrafts}` },
          typed(`other ${otherDrafts}`),
          null,
        );
      await main.flush();
    }
    async function rowsSerializedByAKeystroke(text: string) {
      serialized.mockClear();
      composer.type(text);
      const rows = serialized.mock.calls.length;
      await main.flush();
      return rows;
    }

    await addOtherDraftsTo(1);
    const withFew = await rowsSerializedByAKeystroke("a");
    await addOtherDraftsTo(41);
    const withMany = await rowsSerializedByAKeystroke("b");

    expect(withFew).toBeGreaterThan(0);
    expect(withFew).toBeLessThanOrEqual(3);
    expect(withMany).toBe(withFew);
  },
);

it.each(["signed-out", "signing-in"])(
  "writes a keystroke main refuses as a record write, and the content survives a reopen when main is %s",
  async (status) => {
    const { main, ledger, renderer, composerWrites, authoredEdits } =
      await openAuthedTypingWindow();
    const composer = await mountComposer(renderer);
    if (status === "signed-out") main.setSignedOut();
    else main.setSigningIn();

    composer.type("refused edit");

    expect(authoredEdits()).toBe(1);
    expect(composer.row().draftEditId).toBe(undefined);
    expect(composerWrites).not.toEqual([]);
    expect(await savedComposerRecord(main)).toContain("refused edit");
    main.setSignedIn("account-a", "a@example.test");
    const reopened = await openRenderer(main, ledger, "w3");
    expect(
      JSON.stringify(
        reopened.composer.readComposerDraftSnapshot(address).content,
      ),
    ).toContain("refused edit");
  },
);

it("keeps the newer keystroke when main's publish of an earlier one arrives late, and does not reset the editor", async () => {
  const { main, renderer, publishes } = await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);
  composer.type("a");
  await main.flush();
  const resetEpoch = composer.row().resetEpoch;

  publishes.arm();
  const published = publishes.nextHeld();
  composer.type("b");
  await published;
  composer.type("c");
  publishes.release();
  await main.flush();

  expect(JSON.stringify(composer.handle.getJSON())).toContain("abc");
  const row = composer.row();
  expect(JSON.stringify(row.content)).toContain("abc");
  expect(row.resetEpoch).toBe(resetEpoch);
  expect(await savedComposerRecord(main)).toContain("abc");
});

it.each([false, true])(
  "keeps what was typed over an unreadable older record on recovery (lost reply %s)",
  async (lost) => {
    const seeded = await openChatWithMainAuth(harness);
    seeded.renderer.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, typed("older saved text"), { from: 17, to: 17 });
    expect(await savedComposerRecord(seeded.main)).toContain(
      "older saved text",
    );
    await seeded.ledger.close();
    await seeded.main.quit();

    let unreadable = true;
    const session = new DesktopStateTestAuthSession();
    const main = await DesktopStateTestMain.createIn(
      seeded.main.directory,
      session,
      {
        ...nodeDesktopStateFs,
        readFile: (path) =>
          unreadable && path.includes("/composer-drafts-by-task.")
            ? Promise.reject(
                Object.assign(new Error("cannot read composer record"), {
                  code: "EACCES",
                }),
              )
            : nodeDesktopStateFs.readFile(path),
      },
    );
    harness.preferences = main;
    const ledger = await LandingSendsTestMain.attachWithDraftAccount(
      main.service,
      main.directory,
      new ManualSendsClock(),
      session,
    );
    harness.retirements = ledger;
    main.setSignedIn("account-a", "a@example.test");
    const { renderer, authoredEdits } = await openTypingWindow(main, ledger);
    const composer = await mountComposer(renderer);

    if (lost) ledger.loseNextReply(TYPING_WINDOW, "author-composer-draft");
    composer.type("newer typed text");
    expect(authoredEdits()).toBe(1);
    if (!lost) expect(composer.row().draftEditId).toEqual(expect.any(String));
    await main.flush();
    unreadable = false;
    const saved = await savedComposerRecord(main);

    expect(saved).toContain("newer typed text");
    expect(saved).not.toContain("older saved text");
    const reopened = await openRenderer(main, ledger, "w3");
    expect(
      JSON.stringify(
        reopened.composer.readComposerDraftSnapshot(address).content,
      ),
    ).toContain("newer typed text");
  },
);

it("takes the first edit on immediate Send even if its reply and projection are missing", async () => {
  const { main, ledger, renderer, publishes, authoredEdits } =
    await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);
  publishes.arm();
  ledger.loseNextReply(TYPING_WINDOW, "author-composer-draft");
  composer.type("send immediately");
  const { draftId } = composer.row();
  if (draftId === null) throw new Error("missing first ID");
  expect(authoredEdits()).toBe(1);
  act(() => {
    dispatchCaptured(renderer);
  });
  expect(renderer.session.sent.some((action) => action.kind === "send")).toBe(
    true,
  );
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  publishes.release();
  const sibling = await openRenderer(main, ledger, "reopened");
  expect(
    sibling.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("keeps the base stamp if a declined edit also loses its reply", async () => {
  const { main, ledger, renderer } = await openAuthedTypingWindow();
  const composer = await mountComposer(renderer);
  composer.type("a");
  await main.flush();
  const original = composer.row().draftEditId;
  expect(original).toEqual(expect.any(String));
  main.setSigningIn();
  ledger.loseNextReply(TYPING_WINDOW, "author-composer-draft");
  composer.type("b");
  await main.flush();
  main.setSignedIn("account-a", "a@example.test");
  const sibling = await openRenderer(main, ledger, "reopened");
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: typed("ab"),
    draftEditId: original,
  });
});

it("detaches a declined edit after a lost reply while its host delete is pending", async () => {
  const { main, ledger, renderer } = await openAuthedTypingWindow();
  const { deleteComposerDraftRow } =
    await import("@/lib/drafts/draft-inventory-actions");
  const host = mountEchoHost(renderer, identity.hostId);
  await host.subscribed;
  const composer = await mountComposer(renderer);
  composer.type("a");
  await act(() => host.session.flush(null));
  await main.flush();
  const { draftId, ownerHostId } = composer.row();
  if (draftId === null) throw new Error("missing first ID");
  expect(ownerHostId).toBe(identity.hostId);
  renderer.mirror.releaseDraftMirrorSession(identity.hostId);
  main.setSigningIn();
  ledger.loseNextReply(TYPING_WINDOW, "author-composer-draft");
  composer.type("b");
  await main.flush();
  main.setSignedIn("account-a", "a@example.test");
  act(() => {
    deleteComposerDraftRow(
      { ...address, draftId, ownerHostId, foreign: false },
      null,
    );
  });
  await main.flush();
  const sibling = await openRenderer(main, ledger, "reopened");
  expect(
    sibling.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  composer.type("fresh");
  await main.flush();
  expect(composer.row().draftId).toEqual(expect.any(String));
  expect(composer.row().draftId).not.toBe(draftId);
  expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
    composer.row().draftId,
  );
});

it("saves input when the encoded address exceeds the authorship key limit", async () => {
  const { main, ledger, renderer, calls } = await openAuthedTypingWindow();
  const longAddress = { epicId: "e", chatId: "界".repeat(114) };
  calls.mockClear();
  renderer.composer.setAuthoredComposerSnapshot(
    longAddress,
    identity.hostId,
    typed("a"),
    { from: 2, to: 2 },
  );
  expect(calls.mock.calls.map(([request]) => request.kind)).toEqual([
    "allocate-draft",
  ]);
  const first = renderer.composer.readComposerDraftSnapshot(longAddress);
  expect(first.draftId).not.toBeNull();
  expect(first.draftEditId).toBeUndefined();
  renderer.composer.setAuthoredComposerSnapshot(
    longAddress,
    identity.hostId,
    typed("ab"),
    { from: 3, to: 3 },
  );
  await main.flush();
  const reopened = await openRenderer(main, ledger, "reopened");
  expect(
    reopened.composer.readComposerDraftSnapshot(longAddress),
  ).toMatchObject({ draftId: first.draftId, content: typed("ab") });
});
