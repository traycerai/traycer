import {
  beginSuccessorUpsert,
  mirroredDraft,
} from "./mirrored-draft-delivery.fixture";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  identity,
  mountEchoHost,
  parkComposerProjection,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const COMPOSER_FILE = "composer-drafts-by-task.json";

const harness = createMirroredDraftDeliveryHarness();
const priorLaunch = createMirroredDraftDeliveryHarness();

afterEach(() => {
  cleanup();
});

const EMPTY_DOCUMENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function typedDocument(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function key(chatId: string): string {
  return chatDraftKey({ epicId: address.epicId, chatId });
}

/**
 * A row as an earlier build saved a caret placed in an empty composer, with
 * `changes` laid over it.
 */
function caretOnlyRow(
  chatId: string,
  changes: Readonly<Record<string, unknown>>,
): string {
  return JSON.stringify({
    content: EMPTY_DOCUMENT,
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 0,
    draftId: `draft-${chatId}`,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: `Chat ${chatId}`,
    epicTitle: "Epic",
    ...changes,
  });
}

function typedRow(chatId: string, text: string): string {
  return caretOnlyRow(chatId, {
    content: typedDocument(text),
    selection: { from: text.length + 1, to: text.length + 1 },
    revision: 1,
  });
}

/** A type, not an interface, so it reads as the JSON value a write takes. */
type Seed = {
  readonly drafts: Readonly<Record<string, string>>;
  readonly pendingSubmittedDraftDeletes: Readonly<
    Record<string, { readonly hostId: string; readonly retract: boolean }>
  >;
  readonly draftSlotsByAddress: Readonly<
    Record<string, { readonly draftId: string; readonly used: boolean }>
  >;
};

/**
 * Main over a folder an earlier launch left holding `seed`, written through
 * the real record writer. `ledgerFile` is what the ledger's file holds when
 * the ledger opens, or null for none.
 */
async function launchOverSeededFile(seed: Seed, ledgerFile: string | null) {
  window.localStorage.clear();
  const earlier = await DesktopStateTestMain.create();
  await earlier.service.setItem({
    requestId: "seed-composer-drafts",
    id: { key: COMPOSER_KEY, accountId: null },
    value: { version: 1, state: structuredClone(seed) },
  });
  await earlier.flush();
  await earlier.quit();
  if (ledgerFile !== null)
    await writeFile(join(earlier.directory, "landing-sends.json"), ledgerFile);
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createIn(
    earlier.directory,
    session,
    nodeDesktopStateFs,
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
  return { main, ledger };
}

const SAVED_FILE = z.object({
  body: z.object({
    state: z.object({ drafts: z.record(z.string(), z.string()) }),
  }),
});

/** The chat keys main's composer file holds, once main has written. */
async function savedKeys(main: DesktopStateTestMain): Promise<string[]> {
  await main.flush();
  const text = await readFile(join(main.directory, COMPOSER_FILE), "utf8");
  const saved = SAVED_FILE.parse(JSON.parse(text));
  return Object.keys(saved.body.state.drafts).sort();
}

function windowKeys(renderer: Renderer): string[] {
  return Object.keys(
    renderer.composer.useComposerDraftStore.getState().drafts,
  ).sort();
}

const NO_FENCES = {};

it("saves no row for a caret placed in a chat with no row, and saves the typed text once typed", async () => {
  const { main, renderer } = await openChatWithMainAuth(harness);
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

  act(() => {
    view.focus();
    // The editor reports only a selection that changed: select the empty
    // paragraph's span, then place the caret back in it.
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 1)),
    );
  });
  await main.flush();

  expect(windowKeys(renderer)).toEqual([]);
  expect(await savedKeys(main).catch(() => [])).toEqual([]);

  act(() => {
    view.dispatch(view.state.tr.insertText("typed"));
  });
  await main.flush();

  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(JSON.stringify(row.content)).toContain("typed");
  expect(await savedKeys(main)).toEqual([key(identity.chatId)]);
  const text = await readFile(join(main.directory, COMPOSER_FILE), "utf8");
  expect(text).toContain("typed");
});

it("drops rows an earlier build saved for a caret alone from what two windows hold and from the file, and keeps every typed row", async () => {
  const typed = ["t1", "t2", "t3"];
  const idle = ["i1", "i2", "i3"];
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        ...Object.fromEntries(
          [...typed, ...idle].map((chatId) => [
            key(chatId),
            chatId.startsWith("t")
              ? typedRow(chatId, `text ${chatId}`)
              : caretOnlyRow(chatId, {}),
          ]),
        ),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
  );
  const first = await harness.openRenderer(main, ledger, "w2");
  const second = await harness.openRenderer(main, ledger, "w3");
  const typedKeys = typed.map(key).sort();

  expect(windowKeys(first)).toEqual(typedKeys);
  expect(windowKeys(second)).toEqual(typedKeys);
  const before = { ...second.composer.useComposerDraftStore.getState().drafts };

  first.composer.useComposerDraftStore
    .getState()
    .setSnapshot(
      { epicId: address.epicId, chatId: "t1" },
      typedDocument("t1+"),
      null,
    );
  first.composer.recordComposerAuthoredEdit({
    epicId: address.epicId,
    chatId: "t1",
  });
  await main.flush();

  expect(await savedKeys(main)).toEqual(typedKeys);
  const after = second.composer.useComposerDraftStore.getState().drafts;
  expect(Object.keys(after).sort()).toEqual(typedKeys);
  for (const chatId of ["t2", "t3"])
    expect(after[key(chatId)]).toEqual(before[key(chatId)]);
});

const ANNOTATION = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-note",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "canvas note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

const NEGATIVES: ReadonlyArray<{
  readonly name: string;
  readonly changes: Readonly<Record<string, unknown>>;
}> = [
  { name: "revision", changes: { revision: 1 } },
  { name: "hostRevision", changes: { hostRevision: 1 } },
  {
    name: "content",
    changes: { content: typedDocument(" ") },
  },
  { name: "annotation", changes: { browserAnnotations: [ANNOTATION] } },
  { name: "edit", changes: { draftEditId: "edit:1" } },
  {
    name: "delivery",
    changes: {
      returnedDraftDeliveries: [
        {
          draftId: "returned",
          target: { hostId: "host-a", accountId: "account-a" },
        },
      ],
    },
  },
  {
    name: "publication",
    changes: {
      publication: {
        status: "current",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    },
  },
  { name: "origin", changes: { origin: "replica" } },
  { name: "supersedes", changes: { supersedes: "older" } },
  { name: "owner", changes: { ownerHostId: "host-a" } },
  { name: "fence", changes: {} },
  { name: "lease", changes: {} },
];

it("keeps a row that differs from a never-typed row in one condition, and drops the one that matches", async () => {
  const drafts: Record<string, string> = {
    [key("positive")]: caretOnlyRow("positive", {}),
  };
  for (const { name, changes } of NEGATIVES)
    drafts[key(name)] = caretOnlyRow(name, changes);
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts,
      pendingSubmittedDraftDeletes: {
        "draft-fence": { hostId: "host-a", retract: false },
      },
      draftSlotsByAddress: {
        [key("lease")]: { draftId: "draft-lease", used: false },
      },
    },
    null,
  );
  const renderer = await harness.openRenderer(main, ledger, "w2");
  await main.flush();
  const negatives = NEGATIVES.map(({ name }) => key(name)).sort();

  expect(windowKeys(renderer)).toEqual(negatives);
  expect(await savedKeys(main)).toEqual(negatives);
});

it("keeps a never-typed row on disk while the ledger cannot say its id is live", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: { [key("idle")]: caretOnlyRow("idle", {}) },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    "not a ledger file",
  );
  await harness.openRenderer(main, ledger, "w2");

  expect(await savedKeys(main)).toEqual([key("idle")]);
});

it("does not publish the hidden row when the first key gets a fresh ID", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(identity.chatId)]: typedRow(identity.chatId, "hidden text"),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    "not a ledger file",
  );
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const editor = await harness.openRenderer(main, ledger, "w3");
  const projections: string[] = [];
  harness.cleanup.push(
    main.service.onChange((change) => {
      if (change.kind === "record" && change.id.key === COMPOSER_KEY)
        projections.push(JSON.stringify(change));
    }),
  );
  expect(windowKeys(sibling)).toEqual([]);
  expect(windowKeys(editor)).toEqual([]);
  const hidden = "draft-" + identity.chatId;
  expect(ledger.store.retiredState(hidden)).toBe("unknown");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("new text"),
    { from: 9, to: 9 },
  );
  const fresh = editor.composer.readComposerDraftSnapshot(address).draftId;
  expect(fresh).toEqual(expect.any(String));
  expect(fresh).not.toBe(hidden);
  await main.flush();
  expect(ledger.store.retiredState(hidden)).toBe("unknown");
  expect(projections.join("")).not.toContain("hidden text");
  expect(projections.join("")).toContain("new text");
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId: fresh,
    content: typedDocument("new text"),
  });
});

it("keeps the observed replica sendable while a preference write holds the lane", async () => {
  const original = "draft-" + identity.chatId;
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(identity.chatId)]: caretOnlyRow(identity.chatId, {
          content: typedDocument("replica"),
          revision: 1,
          origin: "replica",
          ownerHostId: "other-host",
          hostRevision: 2,
          syncedGeneration: 1,
        }),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
  );
  const editor = await harness.openRenderer(main, ledger, "w2");
  const sibling = await harness.openRenderer(main, ledger, "w3");
  await main.flush();
  expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
    original,
  );
  await main.service.setItem({
    requestId: "unrelated-settings",
    id: { key: "traycer-gui-app:settings", accountId: null },
    edit: {
      version: 1,
      fields: [{ kind: "set", path: ["pointerCursors"], value: false }],
    },
  });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const write = nodeDesktopStateFs.writeFile.bind(nodeDesktopStateFs);
  const spy = vi
    .spyOn(nodeDesktopStateFs, "writeFile")
    .mockImplementationOnce(async (path, data) => {
      entered.resolve();
      await release.promise;
      await write(path, data);
    });
  const saving = main.flush();
  try {
    await entered.promise;
    editor.composer.setAuthoredComposerSnapshot(
      address,
      identity.hostId,
      typedDocument("fork"),
      { from: 1, to: 1 },
    );
    const fork = editor.composer.readComposerDraftSnapshot(address);
    expect(fork.draftId).not.toBe(original);
    expect(fork.supersedes).toBe(original);
    dispatchCaptured(sibling);
    expect(sibling.session.sent.some((action) => action.kind === "send")).toBe(
      true,
    );
  } finally {
    release.resolve();
    spy.mockRestore();
    await saving;
  }
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w4");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    typedDocument("fork"),
  );
  expect(reopened.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    original,
  );
});

it("forks a replica over a used lease restored from disk without transferring the lease", async () => {
  const id = "draft-" + identity.chatId;
  const slot = key(identity.chatId);
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [slot]: caretOnlyRow(identity.chatId, {
          content: typedDocument("replica"),
          revision: 1,
          origin: "replica",
          ownerHostId: "other-host",
          hostRevision: 2,
          syncedGeneration: 1,
        }),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: { [slot]: { draftId: id, used: true } },
    },
    null,
  );
  const renderer = await harness.openRenderer(main, ledger, "w2");
  const host = mountEchoHost(renderer, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  renderer.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.unbindComposerDraftHost(address, identity.hostId),
  );
  renderer.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("local"),
    { from: 6, to: 6 },
  );
  const fresh = renderer.composer.readComposerDraftSnapshot(address).draftId;
  expect(fresh).not.toBe(id);
  await main.flush();
  const saved = await readFile(join(main.directory, COMPOSER_FILE), "utf8");
  expect(saved).toContain(String(fresh));
  expect(saved).toContain("local");
  await act(() => host.session.flush(null));
  expect(host.upserts).toMatchObject([{ draftId: fresh, supersedes: id }]);
});

it("keeps a first edit over a disk-only lease when the ledger recovers an earlier Send", async () => {
  const before = await priorLaunch.start();
  before.renderer.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("previous"),
    { from: 1, to: 1 },
  );
  await before.main.flush();
  const { draftId } =
    before.renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected previous ID");
  dispatchCaptured(before.renderer);
  const ledgerFile = await readFile(
    join(before.main.directory, "landing-sends.json"),
    "utf8",
  );
  expect(ledgerFile).toContain(draftId);

  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: { [key(identity.chatId)]: { draftId, used: false } },
    },
    "not a ledger file",
  );
  const editor = await harness.openRenderer(main, ledger, "w2");
  expect(ledger.store.retiredState(draftId)).toBe("unknown");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("new text"),
    { from: 9, to: 9 },
  );
  const fresh = editor.composer.readComposerDraftSnapshot(address).draftId;
  expect(fresh).toEqual(expect.any(String));
  expect(fresh).not.toBe(draftId);
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("unknown");

  await writeFile(join(main.directory, "landing-sends.json"), ledgerFile);
  ledger.store.load();
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const sibling = await harness.openRenderer(main, ledger, "w3");
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId: fresh,
    content: typedDocument("new text"),
  });
});

it.each(["text", "pending image"])(
  "keeps the live %s and caret across projections after remap to a live lease",
  async (kind) => {
    const { main, ledger } = await launchOverSeededFile(
      {
        drafts: {},
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: {
          [key(identity.chatId)]: { draftId: "reserved", used: false },
        },
      },
      null,
    );
    const editor = await harness.openRenderer(main, ledger, "w2");
    const content: JsonContent =
      kind === "text"
        ? typedDocument("after")
        : {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: { b64content: "pending-image" },
                  },
                  { type: "text", text: "after" },
                ],
              },
            ],
          };
    const selection = { from: 2, to: 2 };
    editor.composer.setAuthoredComposerSnapshot(
      address,
      identity.hostId,
      content,
      selection,
    );
    // The mounted composer supplies the titles on first ID, before main
    // projects the remap. The user may also have moved the caret by then.
    const store = editor.composer.useComposerDraftStore.getState();
    store.setComposerDraftTitles(address, "Chat", "Epic");
    const moved = { from: 1, to: 1 };
    store.setSelection(address, moved, identity.hostId);
    const { resetEpoch } = editor.composer.readComposerDraftSnapshot(address);
    await main.flush();
    expect(editor.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: "reserved",
      resetEpoch,
      content,
      selection: moved,
      chatTitle: "Chat",
    });
    const sibling = await harness.openRenderer(main, ledger, "w3");
    sibling.composer.setAuthoredComposerSnapshot(
      { ...address, chatId: "other" },
      identity.hostId,
      typedDocument("other chat"),
      { from: 1, to: 1 },
    );
    await main.flush();
    expect(editor.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: "reserved",
      resetEpoch,
      content,
      selection: moved,
      chatTitle: "Chat",
    });
    expect(
      await readFile(join(main.directory, COMPOSER_FILE), "utf8"),
    ).not.toContain("pending-image");
    if (kind === "text") {
      const later = { from: 4, to: 4 };
      sibling.composer.useComposerDraftStore
        .getState()
        .setSelection(address, later, identity.hostId);
      await main.flush();
      sibling.composer.setAuthoredComposerSnapshot(
        { ...address, chatId: "other" },
        identity.hostId,
        typedDocument("another edit"),
        { from: 1, to: 1 },
      );
      await main.flush();
      store.setComposerDraftTitles(address, "Retitled", "Epic");
      await main.flush();
      const reopened = await harness.openRenderer(main, ledger, "w4");
      expect(
        reopened.composer.readComposerDraftSnapshot(address).selection,
      ).toEqual(later);
    }
  },
);

async function holdFirstRemap(
  content: JsonContent,
  loseReply: boolean,
  lease: boolean,
  priorEdits: boolean,
) {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: !lease
        ? NO_FENCES
        : {
            [key(identity.chatId)]: { draftId: "successor", used: false },
          },
    },
    null,
  );
  const bridge = main.openWindow("w2");
  const open = vi.spyOn(main, "openWindow").mockReturnValueOnce(bridge);
  const editor = await harness.openRenderer(main, ledger, "w2");
  open.mockRestore();
  let priorGeneration = 0;
  if (priorEdits) {
    for (const text of ["one", "two"]) {
      editor.composer.setAuthoredComposerSnapshot(
        address,
        identity.hostId,
        typedDocument(text),
        { from: 1, to: 1 },
      );
      await main.flush();
    }
    priorGeneration =
      editor.composer.readComposerDraftSnapshot(address).generation;
  }
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  if (loseReply) ledger.loseNextReply("w2", "author-composer-draft");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    content,
    { from: 2, to: 2 },
  );
  await parked;
  await main.flush();
  return {
    main,
    editor,
    ledger,
    priorGeneration,
    release: async () => {
      bridge.holdReplies = false;
      bridge.releaseReplies();
      await main.flush();
    },
  };
}

it.each([true, false])(
  "preserves a sibling quote when a pending edit is carried away (leased %s)",
  async (lease) => {
    const { main, editor, ledger, release } = await holdFirstRemap(
      typedDocument("typed"),
      !lease,
      lease,
      false,
    );
    editor.mirror.bindComposerDraftHost(address, identity.hostId);
    harness.cleanup.push(() =>
      editor.mirror.unbindComposerDraftHost(address, identity.hostId),
    );
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const quoted = typedDocument("typed with a quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    await editor.mirror.submitComposerDraft(address);
    await main.flush();
    await release();
    const reopened = await harness.openRenderer(main, ledger, "w4");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(quoted);
  },
);

it.each([true, false])(
  "takes a sibling quote after pending authorship (leased %s)",
  async (lease) => {
    const { main, editor, ledger, release } = await holdFirstRemap(
      typedDocument("typed"),
      !lease,
      lease,
      false,
    );
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const original = sibling.composer.readComposerDraftSnapshot(address);
    if (lease) expect(original.draftId).toBe("successor");
    expect(original.draftEditId).toEqual(expect.any(String));
    const quoted = typedDocument("typed with a quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    expect(
      sibling.composer.readComposerDraftSnapshot(address).draftEditId,
    ).toBe(original.draftEditId);
    await main.flush();
    editor.composer.useComposerDraftStore
      .getState()
      .setSelection(address, { from: 1, to: 1 }, identity.hostId);
    await main.flush();
    await release();
    const reopened = await harness.openRenderer(main, ledger, "w4");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(quoted);
    expect(editor.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: original.draftId,
      content: quoted,
    });
  },
);

function addAnnotation(composer: Renderer["composer"]) {
  const { payload } = createStubBrowserAnnotationPayloadFor({
    annotationId: "recovered-browser-annotation",
    tabId: "browser-tab",
    sessionId: "browser-session",
    comment: "Check the marked region",
  });
  composer.useComposerDraftStore.getState().addBrowserAnnotation(address, {
    ...payload,
    kind: "browser-annotation",
    source: {
      kind: "browser",
      tabId: payload.tabId,
      sessionId: payload.sessionId,
      origin: payload.origin,
      pageUrl: payload.pageUrl,
      pageTitle: payload.pageTitle,
    },
    imageHash: "a".repeat(64),
    imageFileName: "annotation.png",
  });
}

it.each(["add", "caret", "carry"])(
  "keeps the sibling annotation on a pending write (%s)",
  async (change) => {
    const addLocal = change === "add";
    const { main, editor, ledger, release } = await holdFirstRemap(
      typedDocument("typed"),
      false,
      true,
      false,
    );
    const { composer } = await harness.openRenderer(main, ledger, "w3");
    addAnnotation(composer);
    const { browserAnnotations, revision } =
      composer.readComposerDraftSnapshot(address);
    expect(browserAnnotations).toHaveLength(1);
    await main.flush();
    const local = {
      ...browserAnnotations[0],
      annotationId: "other-browser-annotation",
    };
    if (addLocal)
      editor.composer.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(address, local);
    if (change === "carry") {
      editor.mirror.bindComposerDraftHost(address, identity.hostId);
      harness.cleanup.push(() =>
        editor.mirror.unbindComposerDraftHost(address, identity.hostId),
      );
      await editor.mirror.submitComposerDraft(address);
    } else {
      editor.composer.useComposerDraftStore
        .getState()
        .setSelection(address, { from: 1, to: 1 }, identity.hostId);
    }
    await main.flush();
    await release();
    const reopened = await harness.openRenderer(main, ledger, "w4");
    if (change === "carry") {
      expect(
        reopened.composer.readComposerDraftSnapshot(address).browserAnnotations,
      ).toEqual(browserAnnotations);
      return;
    }
    for (const who of [editor, reopened]) {
      expect(who.composer.readComposerDraftSnapshot(address)).toMatchObject({
        browserAnnotations: addLocal
          ? [...browserAnnotations, local]
          : browserAnnotations,
        revision: revision + (addLocal ? 1 : 0),
      });
    }
  },
);

function imageDocument(attrs: Record<string, string>): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "imageAttachment", attrs },
          { type: "text", text: "text" },
        ],
      },
    ],
  };
}

it.each([
  [false, true],
  [true, true],
  [true, false],
  [false, false],
])(
  "keeps the live paste when a sibling changes titles (lost %s, leased %s)",
  async (lost, leased) => {
    const content = imageDocument({ b64content: "pending-image" });
    const { main, editor, ledger, release } = await holdFirstRemap(
      content,
      lost,
      leased,
      false,
    );
    const { resetEpoch, draftId } =
      editor.composer.readComposerDraftSnapshot(address);
    const sibling = await harness.openRenderer(main, ledger, "w3");
    sibling.composer.useComposerDraftStore
      .getState()
      .setComposerDraftTitles(address, "Chat", "Epic");
    await main.flush();
    await release();
    sibling.composer.useComposerDraftStore
      .getState()
      .setComposerDraftTitles(address, "Chat", "Retitled");
    await main.flush();
    await editor.composer.useComposerDraftStore.persist.rehydrate();
    expect(editor.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: leased ? "successor" : draftId,
      chatTitle: "Chat",
      epicTitle: "Retitled",
      content,
      resetEpoch,
      selection: { from: 2, to: 2 },
    });
  },
);

it.each([false, true])(
  "reopens an image hashed before the remap projection (lost reply %s)",
  async (lost) => {
    const { main, editor, ledger, release } = await holdFirstRemap(
      imageDocument({ b64content: "pending-image" }),
      lost,
      true,
      false,
    );
    const content = imageDocument({ hash: "a".repeat(64) });
    editor.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, content, { from: 2, to: 2 });
    await release();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    for (const who of [editor, reopened]) {
      expect(who.composer.readComposerDraftSnapshot(address)).toMatchObject({
        draftId: "successor",
        content,
      });
    }
  },
);

it.each([false, true])(
  "keeps both hashes completed separately before projection (lost reply %s)",
  async (lost) => {
    const paste = (done: number): JsonContent => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: ["a", "b"].map((id, index) => ({
            type: "imageAttachment",
            attrs: index < done ? { hash: id.repeat(64) } : { b64content: id },
          })),
        },
      ],
    });
    const { main, editor, ledger, release } = await holdFirstRemap(
      paste(0),
      lost,
      true,
      false,
    );
    const sibling = await harness.openRenderer(main, ledger, "w4");
    sibling.composer.useComposerDraftStore
      .getState()
      .setComposerDraftTitles(address, "Chat", "Epic");
    await main.flush();
    for (const count of [1, 2]) {
      editor.composer.useComposerDraftStore
        .getState()
        .setSnapshot(address, paste(count), { from: 2, to: 2 });
      await main.flush();
      if (count === 1) {
        const observer = await harness.openRenderer(main, ledger, "w5");
        const first = observer.composer.readComposerDraftSnapshot(address);
        observer.composer.composerDraftRememberSynced(
          "successor",
          1,
          first.generation,
          identity.hostId,
        );
        await main.flush();
      }
    }
    await release();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    for (const who of [editor, reopened]) {
      expect(who.composer.readComposerDraftSnapshot(address)).toMatchObject({
        draftId: "successor",
        content: paste(2),
        chatTitle: "Chat",
      });
    }
    expect(reopened.composer.composerDraftIsDirty("successor")).toBe(true);
    await expectUpsert(reopened, "successor", paste(2));
  },
);

it.each(["before", "after"])(
  "keeps a hash completed %s projection after losing the first edit reply",
  async (timing) => {
    const { main, ledger } = await launchOverSeededFile(
      {
        drafts: {},
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: NO_FENCES,
      },
      null,
    );
    const editor = await harness.openRenderer(main, ledger, "w2");
    ledger.loseNextReply("w2", "author-composer-draft");
    editor.composer.setAuthoredComposerSnapshot(
      address,
      identity.hostId,
      imageDocument({ b64content: "pending-image" }),
      { from: 2, to: 2 },
    );
    if (timing === "after") await main.flush();
    const content = imageDocument({ hash: "b".repeat(64) });
    editor.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, content, { from: 2, to: 2 });
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(content);
  },
);

it("keeps the live paste while a late preference open replays an unconfirmed input", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
  );
  const { late, composer } = await openBeforePreferences(main, ledger);
  const content = imageDocument({ b64content: "pending" });
  const selection = { from: 2, to: 2 };
  ledger.loseNextReply("w2", "author-composer-draft");
  composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    content,
    selection,
  );
  await late.attach(COMPOSER_KEY);
  expect(composer.readComposerDraftSnapshot(address)).toMatchObject({
    content,
    selection,
  });
  const hashed = imageDocument({ hash: "b".repeat(64) });
  composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, hashed, selection);
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    hashed,
  );
});

async function expectUpsert(
  renderer: Renderer,
  draftId: string,
  content: JsonContent,
) {
  // The image bytes have already reached the host. Exercise collection
  // and the upsert itself with just blob transfer stubbed out.
  const transport = await import("../../drafts/draft-blob-transport");
  const upload = vi
    .spyOn(transport, "putDraftBlobsForWrite")
    .mockResolvedValue([]);
  harness.cleanup.push(() => upload.mockRestore());
  renderer.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.unbindComposerDraftHost(address, identity.hostId),
  );
  const host = mountEchoHost(renderer, identity.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  await act(() => host.session.flush(null));
  expect(host.upserts).toMatchObject([{ draftId, portable: { content } }]);
}

it.each([false, true])(
  "keeps a paste dirty when an older ACK arrives after sibling metadata (lost reply %s)",
  async (lost) => {
    const { main, editor, ledger, release, priorGeneration } =
      await holdFirstRemap(
        imageDocument({ b64content: "pending" }),
        lost,
        false,
        true,
      );
    const sibling = await harness.openRenderer(main, ledger, "w3");
    sibling.composer.useComposerDraftStore
      .getState()
      .setComposerDraftTitles(address, "Chat", "Epic");
    await main.flush();
    await release();
    const before = editor.composer.readComposerDraftSnapshot(address);
    if (before.draftId === null) throw new Error("expected a live draft");
    const hashed = imageDocument({ hash: "a".repeat(64) });
    editor.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, hashed, { from: 2, to: 2 });
    editor.composer.composerDraftRememberSynced(
      before.draftId,
      1,
      priorGeneration,
      identity.hostId,
    );
    expect(editor.composer.composerDraftIsDirty(before.draftId)).toBe(true);
    await expectUpsert(editor, before.draftId, hashed);
  },
);

it.each([true, false])(
  "takes a sibling acknowledgement only for the complete remapped document (lost reply %s)",
  async (lost) => {
    const { main, editor, ledger, release } = await holdFirstRemap(
      typedDocument("typed"),
      lost,
      true,
      false,
    );
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const row = sibling.composer.readComposerDraftSnapshot(address);
    sibling.composer.composerDraftRememberSynced(
      "successor",
      1,
      row.generation,
      identity.hostId,
    );
    await main.flush();
    await release();
    expect(editor.composer.composerDraftIsDirty("successor")).toBe(false);
    const content = typedDocument("newer host text");
    editor.composer.applyComposerHostDocument({
      ...mirroredDraft({
        draftId: "successor",
        kind: "chat-composer",
        chatId: address.chatId,
        content,
      }),
      revision: 2,
    });
    expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
      content,
    );
  },
);

it.each(["debounce", "flush"])(
  "mirrors a restored edit admitted before binding without a second check on %s",
  async (mode) => {
    const { main, ledger } = await launchOverSeededFile(
      {
        drafts: {},
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: {
          [key(identity.chatId)]: { draftId: "successor", used: false },
        },
      },
      null,
    );
    const editor = await harness.openRenderer(main, ledger, "w2");
    const host = mountEchoHost(editor, identity.hostId);
    harness.cleanup.push(() =>
      editor.mirror.releaseDraftMirrorSession(identity.hostId),
    );
    await host.subscribed;
    await host.session.refresh();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    harness.cleanup.push(() => vi.useRealTimers());
    const content = typedDocument("confirmed");
    editor.composer.setAuthoredComposerSnapshot(
      address,
      identity.hostId,
      content,
      { from: 1, to: 1 },
    );
    editor.mirror.bindComposerDraftHost(address, identity.hostId);
    harness.cleanup.push(() =>
      editor.mirror.unbindComposerDraftHost(address, identity.hostId),
    );
    // Both the timer and blur start collection before the asynchronous
    // dispatch guards. Neither needs to ask main again on the caller's stack.
    const calls = vi.spyOn(editor.landingSends, "call");
    const pass = mode === "flush" ? host.session.flush(null) : null;
    if (mode === "debounce") vi.advanceTimersByTime(0);
    const immediate = calls.mock.calls.map(([request]) => request.kind);
    vi.useRealTimers();
    await pass;
    expect(immediate).not.toContain("check-draft");
    await main.flush();
    await host.session.drainWrites(["successor"]);
    expect(host.upserts).toMatchObject([
      { draftId: "successor", portable: { content } },
    ]);
  },
);

it("keeps a remapped acknowledgement clean after a sibling renumbers the row", async () => {
  const { main, ledger, renderer: sender } = await harness.start();
  sender.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("sent"),
    { from: 1, to: 1 },
  );
  await main.flush();
  const bridge = main.openWindow("w2");
  const open = vi.spyOn(main, "openWindow").mockReturnValueOnce(bridge);
  const editor = await harness.openRenderer(main, ledger, "w2");
  open.mockRestore();
  const original = editor.composer.readComposerDraftSnapshot(address);
  const receive = vi
    .spyOn(bridge, "receive")
    .mockImplementation(() => undefined);
  dispatchCaptured(sender);
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("after"),
    { from: 1, to: 1 },
  );
  await parked;
  await main.flush();
  const { draftId, generation } =
    editor.composer.readComposerDraftSnapshot(address);
  if (draftId === null || draftId === original.draftId)
    throw new Error("expected successor");
  expect(generation).toBeGreaterThan(1);
  const sibling = await harness.openRenderer(main, ledger, "w3");
  sibling.composer.useComposerDraftStore
    .getState()
    .setComposerDraftTitles(address, "Chat", "Epic");
  await main.flush();
  editor.composer.composerDraftRememberSynced(
    draftId,
    1,
    generation,
    identity.hostId,
  );
  await main.flush();
  receive.mockRestore();
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w4");
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId,
    hostRevision: 1,
    chatTitle: "Chat",
  });
  expect(reopened.composer.composerDraftIsDirty(draftId)).toBe(false);
  const content = typedDocument("newer host text");
  reopened.composer.applyComposerHostDocument({
    ...mirroredDraft({
      draftId,
      kind: "chat-composer",
      chatId: address.chatId,
      content,
    }),
    revision: 2,
  });
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
});

it("keeps a later attachment dirty after a sibling retitles a complete draft", async () => {
  const { main, editor, ledger, release } = await holdFirstRemap(
    typedDocument("complete"),
    false,
    false,
    true,
  );
  const { draftId, generation } =
    editor.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected typed draft");
  const sibling = await harness.openRenderer(main, ledger, "w3");
  sibling.composer.useComposerDraftStore
    .getState()
    .setComposerDraftTitles(address, "Chat", "Epic");
  await main.flush();
  await release();
  const hashed = imageDocument({ hash: "a".repeat(64) });
  editor.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, hashed, { from: 2, to: 2 });
  editor.composer.composerDraftRememberSynced(
    draftId,
    1,
    generation,
    identity.hostId,
  );
  expect(editor.composer.composerDraftIsDirty(draftId)).toBe(true);
  await expectUpsert(editor, draftId, hashed);
});

it("keeps a sibling successor dirty when the previous text is acknowledged", async () => {
  const { main, ledger, editor, release } = await holdFirstRemap(
    typedDocument("before"),
    false,
    true,
    false,
  );
  const acknowledge = await beginSuccessorUpsert(
    editor,
    "successor",
    identity.hostId,
    undefined,
  );
  const sibling = await harness.openRenderer(main, ledger, "w3");
  const content = typedDocument("later sibling text");
  sibling.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    content,
    { from: 2, to: 2 },
  );
  await main.flush();
  await release();
  expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
  await acknowledge();
  await main.flush();
  expect(editor.composer.composerDraftIsDirty("successor")).toBe(true);
  const reopened = await harness.openRenderer(main, ledger, "w4");
  expect(reopened.composer.composerDraftIsDirty("successor")).toBe(true);
  await expectUpsert(reopened, "successor", content);
});

it("protects a sibling's pending paste over an unchanged host document from a host delete", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: {},
    },
    null,
  );
  const first = await harness.openRenderer(main, ledger, "w1");
  const host = mountEchoHost(first, identity.hostId);
  harness.cleanup.push(() =>
    first.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  const draftId = "own-document";
  first.composer.applyComposerHostDocument(
    mirroredDraft({
      draftId,
      kind: "chat-composer",
      chatId: address.chatId,
      content: typedDocument("text"),
    }),
  );
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const paste = imageDocument({ b64content: "pending" });
  sibling.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    paste,
    { from: 2, to: 2 },
  );
  await main.flush();
  expect(first.composer.composerDraftIsDirty(draftId)).toBe(true);
  host.emitDelete(draftId, 2);
  await main.flush();
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId,
    content: paste,
  });
});

it("uploads a fresh edit after restarting with a detached used successor", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(identity.chatId)]: caretOnlyRow(identity.chatId, {
          draftId: null,
        }),
      },
      pendingSubmittedDraftDeletes: {
        successor: { hostId: identity.hostId, retract: false },
      },
      draftSlotsByAddress: {
        [key(identity.chatId)]: { draftId: "successor", used: true },
      },
    },
    null,
  );
  const editor = await harness.openRenderer(main, ledger, "w2");
  editor.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() =>
    editor.mirror.unbindComposerDraftHost(address, identity.hostId),
  );
  const host = mountEchoHost(editor, identity.hostId);
  harness.cleanup.push(() =>
    editor.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  await host.session.refresh();
  await main.flush();
  const content = typedDocument("after delete");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    content,
    { from: 1, to: 1 },
  );
  await main.flush();
  await host.session.flush(null);
  const { draftId } = editor.composer.readComposerDraftSnapshot(address);
  expect(draftId).not.toBe("successor");
  expect(host.upserts).toMatchObject([{ draftId, portable: { content } }]);
});

it("keeps a sibling quote moved by Send when an unconfirmed edit is carried away", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: {},
    },
    null,
  );
  const bridge = main.openWindow("w1");
  const open = vi.spyOn(main, "openWindow").mockReturnValueOnce(bridge);
  const editor = await harness.openRenderer(main, ledger, "w1");
  open.mockRestore();
  editor.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() =>
    editor.mirror.unbindComposerDraftHost(address, identity.hostId),
  );
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("sent"),
    { from: 1, to: 1 },
  );
  await main.flush();
  const original = editor.composer.readComposerDraftSnapshot(address);
  const release = parkComposerProjection(main, "w2");
  const sender = await harness.openRenderer(main, ledger, "w2");
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  ledger.loseNextReply("w1", "author-composer-draft");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("local"),
    { from: 1, to: 1 },
  );
  await parked;
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w3");
  const quoted = typedDocument("local with a quote");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  dispatchCaptured(sender);
  await main.flush();
  const kept = sibling.composer.readComposerDraftSnapshot(address);
  expect(kept.draftId).not.toBe(original.draftId);
  expect(kept.content).toEqual(quoted);
  await editor.mirror.submitComposerDraft(address);
  await main.flush();
  bridge.holdReplies = false;
  bridge.releaseReplies();
  release();
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w4");
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId: kept.draftId,
    content: quoted,
  });
});

async function openBeforePreferences(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
  const { launchDesktopDraftWindowAttachingLate } =
    await import("./desktop-draft-window");
  const late = await launchDesktopDraftWindowAttachingLate(
    main,
    "w2",
    () => undefined,
  );
  const port = await import("../landing-sends-port");
  port.installDesktopLandingSends(ledger.openWindow("w2").landingSends);
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: identity.userId,
      userName: "tester",
      email: "tester@example.test",
    },
  });
  const composer = await import("@/stores/composer/composer-draft-store");
  return { late, composer };
}

it.each([false, true])(
  "allows Send of a saved row while a second window types before attaching preferences (ledger fault %s)",
  async (fault) => {
    const { main, ledger } = await launchOverSeededFile(
      {
        drafts: {
          [key(identity.chatId)]: typedRow(identity.chatId, "original"),
        },
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: NO_FENCES,
      },
      null,
    );
    const release = parkComposerProjection(main, "w1");
    const sender = await harness.openRenderer(main, ledger, "w1");
    const { late, composer } = await openBeforePreferences(main, ledger);
    await main.flush();
    const read = fault
      ? vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
          throw Object.assign(new Error("unreadable"), { code: "EACCES" });
        })
      : null;
    if (fault) {
      ledger.store.load();
      expect(ledger.store.retirementReady()).toBe(false);
    }
    const content = typedDocument("unseen edit");
    composer.setAuthoredComposerSnapshot(address, identity.hostId, content, {
      from: 2,
      to: 2,
    });
    try {
      dispatchCaptured(sender);
    } finally {
      read?.mockRestore();
      if (fault) ledger.store.load();
    }
    release();
    await late.attach(COMPOSER_KEY);
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(content);
  },
);

it("distinguishes a stale sibling title from a newer draft with the same saved text", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: {},
    },
    null,
  );
  const first = await harness.openRenderer(main, ledger, "w1");
  const old = mirroredDraft({
    draftId: "acknowledged",
    kind: "chat-composer",
    chatId: address.chatId,
    content: typedDocument("old"),
  });
  first.composer.applyComposerHostDocument(old);
  await main.flush();
  const content = typedDocument("text");
  first.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    content,
    { from: 2, to: 2 },
  );
  await main.flush();
  const release = parkComposerProjection(main, "w2");
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const row = first.composer.readComposerDraftSnapshot(address);
  first.composer.composerDraftRememberSynced(
    old.draftId,
    2,
    row.generation,
    identity.hostId,
  );
  await main.flush();
  sibling.composer.useComposerDraftStore
    .getState()
    .setComposerDraftTitles(address, "Retitled", "Epic");
  await main.flush();
  sibling.composer.setAuthoredComposerSnapshot(
    { ...address, chatId: "other" },
    identity.hostId,
    typedDocument("other"),
    { from: 1, to: 1 },
  );
  await main.flush();
  release();
  await main.flush();
  first.composer.applyComposerHostDocument(old);
  expect(first.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content,
    hostRevision: 2,
    chatTitle: "Retitled",
  });
  expect(first.composer.composerDraftIsDirty(old.draftId)).toBe(false);

  // An unrelated annotation in this window advances the revision
  // independently of the paste. The two counters can tie.
  const resume = parkComposerProjection(main, "w2");
  addAnnotation(first.composer);
  await main.flush();
  const annotated = first.composer.readComposerDraftSnapshot(address);
  // A new edit can retain the stamp during sign-in. Its pending image is
  // stripped on disk, so neither the stamp nor the text reveals the edit.
  main.setSigningIn();
  sibling.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    imageDocument({ b64content: "pending" }),
    { from: 2, to: 2 },
  );
  await main.flush();
  main.setSignedIn("account-a", "a@example.test");
  sibling.composer.setAuthoredComposerSnapshot(
    { ...address, chatId: "other" },
    identity.hostId,
    typedDocument("changed"),
    { from: 1, to: 1 },
  );
  await main.flush();
  expect(first.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content,
    draftEditId: row.draftEditId,
    revision: annotated.revision,
  });
  resume();
  expect(first.composer.composerDraftIsDirty(old.draftId)).toBe(true);
  first.composer.applyComposerHostDocument({ ...old, revision: 3 });
  expect(first.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
});

it("flushes a lost-reply edit acknowledged in a sibling without re-uploading it", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {},
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: {},
    },
    null,
  );
  const bridge = main.openWindow("w1");
  const open = vi.spyOn(main, "openWindow").mockReturnValueOnce(bridge);
  const editor = await harness.openRenderer(main, ledger, "w1");
  open.mockRestore();
  const host = mountEchoHost(editor, identity.hostId);
  editor.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() => {
    editor.mirror.unbindComposerDraftHost(address, identity.hostId);
    editor.mirror.releaseDraftMirrorSession(identity.hostId);
  });
  await host.subscribed;
  await host.session.refresh();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  harness.cleanup.push(() => vi.useRealTimers());
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  ledger.loseNextReply("w1", "author-composer-draft");
  editor.composer.setAuthoredComposerSnapshot(
    address,
    identity.hostId,
    typedDocument("typed"),
    { from: 2, to: 2 },
  );
  await parked;
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const row = sibling.composer.readComposerDraftSnapshot(address);
  if (row.draftId === null) throw new Error("missing draft");
  sibling.composer.composerDraftRememberSynced(
    row.draftId,
    1,
    row.generation,
    identity.hostId,
  );
  await main.flush();
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await main.flush();
  expect(editor.composer.composerDraftIsDirty(row.draftId)).toBe(false);
  const sent = vi.spyOn(host.streamSession, "sendClientFrame");
  await host.session.flush(null);
  expect(host.upserts).toHaveLength(0);
  expect(sent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "flush", draftIds: [row.draftId] }),
    null,
  );
});
