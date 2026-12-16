import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { legacyComposerDraftId } from "@traycer-clients/shared/legacy-composer-draft-id";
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
  base,
  dispatchCaptured,
  parkComposerProjection,
  holdComposerProjections,
  identity,
  mountEchoHost,
  mountSharedEchoHost,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const COMPOSER_FILE = "composer-drafts-by-task.json";

const harness = createMirroredDraftDeliveryHarness();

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
async function launchOverSeededFile(
  seed: Seed,
  ledgerFile: string | null,
  fs: typeof nodeDesktopStateFs,
) {
  return launchOverComposerHistory(seed, ledgerFile, fs, false);
}

async function launchOverComposerHistory(
  seed: Seed,
  ledgerFile: string | null,
  fs: typeof nodeDesktopStateFs,
  afterRemoval: boolean,
) {
  window.localStorage.clear();
  const earlier = await DesktopStateTestMain.create();
  if (afterRemoval) {
    await earlier.service.removeItem({
      requestId: "remove-composer-drafts",
      clearRevision: 0,
      id: { key: COMPOSER_KEY, accountId: null },
    });
  }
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
    fs,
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

async function mountSourceEditor() {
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

  return view;
}

it("saves no row for a caret placed in a chat with no row, and saves the typed text once typed", async () => {
  const { main, renderer } = await openChatWithMainAuth(harness);
  const view = await mountSourceEditor();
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
    nodeDesktopStateFs,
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
    nodeDesktopStateFs,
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
    nodeDesktopStateFs,
  );
  await harness.openRenderer(main, ledger, "w2");

  expect(await savedKeys(main)).toEqual([key("idle")]);
});

async function openCarryEditor(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
  const bridge = main.openWindow("w2");
  const open = vi.spyOn(main, "openWindow").mockReturnValueOnce(bridge);
  const editor = await harness
    .openRenderer(main, ledger, "w2")
    .finally(() => open.mockRestore());
  return { editor, bridge };
}

function bindSource(editor: Renderer) {
  editor.mirror.bindComposerDraftHost(address, identity.hostId);
  harness.cleanup.push(() =>
    editor.mirror.unbindComposerDraftHost(address, identity.hostId),
  );
}

async function connectedHost(editor: Renderer) {
  const host = mountEchoHost(editor, identity.hostId);
  harness.cleanup.push(() =>
    editor.mirror.releaseDraftMirrorSession(identity.hostId),
  );
  await host.subscribed;
  await host.session.refresh();
  return host;
}

function authorSource(editor: Renderer) {
  editor.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, typedDocument("typed"), { from: 2, to: 2 });
  editor.composer.recordComposerAuthoredEdit(address);
  const id = editor.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing source draft");
  return id;
}

it.each([
  { connected: true, lost: false },
  { connected: true, lost: true },
  { connected: false, lost: true },
])(
  "keeps a sibling's quote publishable after a stale carry (connected $connected, lost reply $lost)",
  async ({ connected, lost }) => {
    const { main, ledger } = await openChatWithMainAuth(harness);
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bridge.holdReplies = true;
    const parked = bridge.replyParked();
    if (lost) ledger.loseNextReply("w2", "author-draft");
    const id = authorSource(editor);
    await parked;
    await main.flush();
    const host = connected ? await connectedHost(editor) : null;
    bindSource(editor);
    const upload = host === null ? null : await holdUpload(host.session, id);
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const quoted = typedDocument("typed with a quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
      id,
    );
    const siblingHost = connected ? await connectedHost(sibling) : null;
    bindSource(sibling);
    const publish =
      siblingHost === null ? null : await holdUpload(siblingHost.session, id);
    if (siblingHost !== null) expect(siblingHost.upserts).toEqual([]);
    await main.flush();
    const submitted = editor.mirror.submitComposerDraft(address);
    await main.flush();
    bridge.holdReplies = false;
    bridge.releaseReplies();
    await submitted;
    await main.flush();
    if (upload !== null) await upload();
    if (publish !== null) {
      await publish();
      expect(siblingHost?.upserts).toMatchObject([
        { draftId: id, portable: { content: quoted } },
      ]);
      await main.flush();
    }
    if (host !== null) {
      await host.session.flush(null);
      await host.session.drainWrites([id]);
      expect(host.deletes).toEqual([]);
      // The old collected upload was invalidated. Only the restored
      // document may leave the submitting window.
      expect(host.upserts).toMatchObject([
        { draftId: id, portable: { content: quoted } },
      ]);
    }
    const reopened = await harness.openRenderer(main, ledger, "w4");
    expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: id,
      content: quoted,
    });
    expect(reopened.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
      false,
    );
    if (!connected) await expectUpsert(reopened, id, quoted);
  },
);

it("does not let a delayed host echo restore a submitted source draft before new typing", async () => {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bindSource(editor);
  const id = authorSource(editor);
  await main.flush();
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  const submitted = editor.mirror.submitComposerDraft(address);
  await main.flush();
  await parked;

  const { composerDocument } =
    await import("../../drafts/__tests__/draft-listing-test-support");
  await editor.mirror.applyIncomingDraftDocument({
    ...composerDocument(id, 1, address),
    ownerHostId: identity.hostId,
  });
  expect(editor.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  editor.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, typedDocument("new typing"), null);
  editor.composer.recordComposerAuthoredEdit(address);
  const freshId = editor.composer.readComposerDraftSnapshot(address).draftId;
  expect(freshId).not.toBeNull();
  expect(freshId).not.toBe(id);

  bridge.holdReplies = false;
  bridge.releaseReplies();
  await submitted;
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId: freshId,
    content: typedDocument("new typing"),
  });
});

it.each([
  { lost: false, delayed: false },
  { lost: true, delayed: false },
  { lost: false, delayed: true },
  { lost: true, delayed: true },
])(
  "waits for the composer file before deleting a carried draft (lost $lost, delayed $delayed)",
  async ({ lost, delayed }) => {
    let unreadable = true;
    const { main, ledger } = await launchOverComposerHistory(
      {
        drafts: { [key("other")]: typedRow("other", "keep this") },
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: NO_FENCES,
      },
      null,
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
      lost && delayed,
    );
    const { editor, bridge } = await openCarryEditor(main, ledger);
    const host = await connectedHost(editor);
    bridge.holdReplies = delayed;
    bindSource(editor);
    if (lost) ledger.loseNextReply("w2", "author-draft");
    const id = authorSource(editor);
    const submitted = editor.mirror.submitComposerDraft(address);
    await main.flush();
    expect(host.deletes).toEqual([]);
    unreadable = false;
    await main.flush();
    bridge.holdReplies = false;
    bridge.releaseReplies();
    await submitted;
    await main.flush();
    expect(host.deletes).toEqual([id]);
    expect(host.upserts).toEqual([]);
    const reopened = await harness.openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    expect(
      reopened.composer.readComposerDraftSnapshot({
        ...address,
        chatId: "other",
      }).content,
    ).toEqual(typedDocument("keep this"));
  },
);

async function expectUpsert(
  renderer: Renderer,
  draftId: string,
  content: JsonContent,
) {
  bindSource(renderer);
  const host = await connectedHost(renderer);
  await act(() => host.session.flush(null));
  expect(host.upserts).toMatchObject([{ draftId, portable: { content } }]);
}

it.each([
  { lost: true, intervening: false },
  { lost: false, intervening: false },
  { lost: true, intervening: true },
])(
  "checks the quote against the live successor (lost reply $lost, intervening quote $intervening)",
  async ({ lost, intervening }) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    bindSource(renderer);
    const id = authorSource(renderer);
    await main.flush();
    const release = parkComposerProjection(main, "w2");
    const sibling = await harness.openRenderer(main, ledger, "w2");
    await renderer.mirror.submitComposerDraft(address);
    await main.flush();
    expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
      id,
    );
    if (lost) ledger.loseNextReply("w2", "author-draft");
    const store = sibling.composer.useComposerDraftStore.getState();
    store.setSnapshot(address, typedDocument("typed more"), null);
    sibling.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    const copier = await harness.openRenderer(main, ledger, "w3");
    bindSource(copier);
    const successor =
      copier.composer.readComposerDraftSnapshot(address).draftId;
    if (successor === null || successor === id)
      throw new Error("missing successor");
    const quoted = typedDocument("typed more with quote");
    const expected = intervening
      ? typedDocument("typed more with sibling quote")
      : quoted;
    if (intervening) {
      copier.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, expected, null);
      await main.flush();
    }
    store.replaceDraft(address, quoted, null);
    await main.flush();
    if (!intervening) await copier.mirror.submitComposerDraft(address);
    release();
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w4");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      expected,
    );
    expect(
      reader.composer.composerSubmittedDraftDeleteIsPending(successor),
    ).toBe(false);
    await expectUpsert(reader, successor, expected);
  },
);

it("keeps the quoting window's edit when it lost its own authorship reply", async () => {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  ledger.loseNextReply("w2", "author-draft");
  const id = authorSource(editor);
  await parked;
  await main.flush();
  const copier = await harness.openRenderer(main, ledger, "w3");
  bindSource(copier);
  const quoted = typedDocument("typed with a quote");
  editor.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  await copier.mirror.submitComposerDraft(address);
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await main.flush();
  const reader = await harness.openRenderer(main, ledger, "w4");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  expect(reader.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(false);
  await expectUpsert(reader, id, quoted);
});

it("saves the writer's host acknowledgement after a lost edit reply and quote", async () => {
  const { main, ledger, renderer } = await openChatWithMainAuth(harness);
  const host = await connectedHost(renderer);
  ledger.loseNextReply("w1", "author-draft");
  const id = authorSource(renderer);
  await main.flush();
  const quoted = typedDocument("typed with quote");
  bindSource(renderer);
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await act(() => host.session.flush(null));
  await main.flush();
  expect(host.upserts).toMatchObject([
    { draftId: id, portable: { content: quoted } },
  ]);
  expect(
    renderer.composer.readComposerDraftSnapshot(address).hostRevision,
  ).toBe(1);
  const reader = await harness.openRenderer(main, ledger, "w2");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  expect(reader.composer.composerDraftIsDirty(id)).toBe(false);
});

it("keeps both tasks when a legacy source has the same derived id as another draft", async () => {
  const other = { ...address, epicId: "other-task" };
  const clone = { ...address, chatId: "clone" };
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(address.chatId)]: caretOnlyRow(address.chatId, {
          draftId: undefined,
          content: typedDocument("first"),
        }),
        [chatDraftKey(other)]: caretOnlyRow(address.chatId, {
          draftId: undefined,
          content: typedDocument("second"),
        }),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
    nodeDesktopStateFs,
  );
  const editor = await harness.openRenderer(main, ledger, "w1");
  bindSource(editor);
  const { carryComposerDraft } =
    await import("../../drafts/carry-composer-draft");
  carryComposerDraft(address, clone);
  await main.flush();
  await ledger.close();
  await main.quit();
  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const reopened = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  const reader = await harness.openRenderer(restarted, reopened, "w2");
  expect(reader.composer.readComposerDraftSnapshot(clone).content).toEqual(
    typedDocument("first"),
  );
  expect(reader.composer.readComposerDraftSnapshot(other).content).toEqual(
    typedDocument("second"),
  );
  expect(
    reader.composer.composerSubmittedDraftDeleteIsPending(
      legacyComposerDraftId(address.chatId),
    ),
  ).toBe(false);
});

it.each([false, true])(
  "leaves the source intact if the clone write cannot reach main (replica %s)",
  async (replica) => {
    const { main, ledger } = await openSavedSource(nodeDesktopStateFs, replica);
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bindSource(editor);
    const host = await connectedHost(editor);
    await main.flush();
    const clone = { ...address, chatId: "clone" };
    const { carryComposerDraft } =
      await import("../../drafts/carry-composer-draft");
    const write = bridge.setItem.bind(bridge);
    let rejected = false;
    const spy = vi.spyOn(bridge, "setItem").mockImplementation((request) => {
      if (
        request.edit?.fields.some(
          (field) =>
            field.kind === "set" && field.path[1] === chatDraftKey(clone),
        )
      ) {
        rejected = true;
        return Promise.reject(new Error("lost clone write"));
      }
      return write(request);
    });
    harness.cleanup.push(() => spy.mockRestore());
    carryComposerDraft(address, clone);
    expect(editor.composer.readComposerDraftSnapshot(clone).content).toEqual(
      typedDocument("typed"),
    );
    await main.flush();
    expect(rejected).toBe(true);
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      typedDocument("typed"),
    );
    expect(host.deletes).toEqual([]);
    expect(host.retracts).toEqual([]);
  },
);

it.each([
  { sameId: false, afterRemoval: false },
  { sameId: true, afterRemoval: false },
  { sameId: false, afterRemoval: true },
  { sameId: true, afterRemoval: true },
])(
  "allows a second carry after a lost reply and file recovery (same ID $sameId, cutoff $afterRemoval)",
  async ({ sameId, afterRemoval }) => {
    let unreadable = true;
    const { main, ledger } = await launchOverComposerHistory(
      {
        drafts: { [key(address.chatId)]: typedRow(address.chatId, "on disk") },
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: NO_FENCES,
      },
      null,
      {
        ...nodeDesktopStateFs,
        readFile: (path) =>
          unreadable && path.includes("/composer-drafts-by-task.")
            ? Promise.reject(
                Object.assign(new Error("cannot read"), { code: "EACCES" }),
              )
            : nodeDesktopStateFs.readFile(path),
      },
      afterRemoval,
    );
    const { editor } = await openCarryEditor(main, ledger);
    bindSource(editor);
    if (sameId) {
      const { composerDocument } =
        await import("../../drafts/__tests__/draft-listing-test-support");
      editor.composer.applyComposerHostDocument({
        ...composerDocument(`draft-${address.chatId}`, 1, address),
        ownerHostId: identity.hostId,
      });
      expect(editor.composer.readComposerDraftSnapshot(address).draftId).toBe(
        `draft-${address.chatId}`,
      );
    }
    ledger.loseNextReply("w2", "author-draft");
    authorSource(editor);
    const { carryComposerDraft } =
      await import("../../drafts/carry-composer-draft");
    const clone = { ...address, chatId: "first-clone" };
    carryComposerDraft(address, clone);
    await main.flush();
    unreadable = false;
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(clone).content).toEqual(
      typedDocument("typed"),
    );
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      typedDocument("on disk"),
    );
    bindSource(reader);
    const again = await import("../../drafts/carry-composer-draft");
    const second = { ...address, chatId: "second-clone" };
    again.carryComposerDraft(address, second);
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w4");
    expect(reopened.composer.readComposerDraftSnapshot(second).content).toEqual(
      typedDocument("on disk"),
    );
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);

it("opens the clone at once and retires the matching source once main accepts it", async () => {
  const { main, ledger, renderer } = await openChatWithMainAuth(harness);
  const { carryComposerDraft } =
    await import("../../drafts/carry-composer-draft");
  const clone = { ...address, chatId: "clone" };
  bindSource(renderer);
  ledger.loseNextReply("w1", "author-draft");
  const id = authorSource(renderer);
  await main.flush();
  carryComposerDraft(address, clone);
  expect(renderer.composer.readComposerDraftSnapshot(clone).content).toEqual(
    typedDocument("typed"),
  );
  expect(
    renderer.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(clone).content).toEqual(
    typedDocument("typed"),
  );
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  expect(reopened.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
    true,
  );
  const host = await connectedHost(reopened);
  expect(host.deletes).toEqual([id]);
});

async function holdUpload(
  session: { flush(ids: readonly string[]): Promise<void> },
  id: string,
) {
  const blobs = await import("../../drafts/draft-blob-transport");
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const spy = vi
    .spyOn(blobs, "putDraftBlobsForWrite")
    .mockImplementationOnce(async () => {
      started.resolve();
      await resume.promise;
      return [];
    });
  harness.cleanup.push(() => spy.mockRestore());
  const uploading = session.flush([id]);
  await started.promise;
  return async () => {
    resume.resolve();
    await uploading;
  };
}

it("keeps the fork delete and ancestor retract together before the detach reply", async () => {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bindSource(editor);
  const { composerDocument } =
    await import("../../drafts/__tests__/draft-listing-test-support");
  editor.composer.applyComposerHostDocument({
    ...composerDocument("ancestor", 1, address),
    origin: "replica",
  });
  await main.flush();
  editor.composer.useComposerDraftStore.getState().detachDraftIdentity(address);
  const id = editor.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null || id === "ancestor") throw new Error("expected a fork");
  await main.flush();
  bridge.holdReplies = true;
  const submitted = editor.mirror.submitComposerDraft(address);
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(reopened.composer.pendingSubmittedDraftDelete(id)).toEqual({
    accountId: identity.userId,
    hostId: identity.hostId,
    retract: false,
  });
  expect(reopened.composer.pendingSubmittedDraftDelete("ancestor")).toEqual({
    accountId: identity.userId,
    hostId: identity.hostId,
    retract: true,
  });
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await submitted;
});

async function openSavedSource(
  fs: typeof nodeDesktopStateFs,
  replica: boolean,
) {
  return launchOverSeededFile(
    {
      drafts: {
        [key(address.chatId)]: replica
          ? caretOnlyRow(address.chatId, {
              content: typedDocument("typed"),
              revision: 1,
              hostRevision: 1,
              syncedGeneration: 1,
              ownerHostId: "other-host",
              origin: "replica",
            })
          : typedRow(address.chatId, "typed"),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
    fs,
  );
}

it.each(["unbound", "replica"])(
  "preserves an unseen quote on a stale %s carry",
  async (mode) => {
    const { main, ledger } = await openSavedSource(
      nodeDesktopStateFs,
      mode === "replica",
    );
    const sibling = await harness.openRenderer(main, ledger, "w1");
    const { editor } = await openCarryEditor(main, ledger);
    const { carryComposerDraft } =
      await import("../../drafts/carry-composer-draft");
    const clone = { ...address, chatId: "clone" };
    const host = await connectedHost(editor);
    if (mode === "replica") bindSource(editor);
    const quoted = typedDocument("typed with quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    carryComposerDraft(address, clone);
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(clone).content).toEqual(
      typedDocument("typed"),
    );
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      quoted,
    );
    expect(host.retracts).toEqual([]);
    expect(host.deletes).toEqual([]);
  },
);

it.each(["unbound", "replica"])(
  "moves a matching %s source with only the intended host action",
  async (mode) => {
    const { main, ledger } = await openSavedSource(
      nodeDesktopStateFs,
      mode === "replica",
    );
    const { editor } = await openCarryEditor(main, ledger);
    const { carryComposerDraft } =
      await import("../../drafts/carry-composer-draft");
    const clone = { ...address, chatId: "clone" };
    const host = await connectedHost(editor);
    if (mode === "replica") bindSource(editor);
    const id = editor.composer.readComposerDraftSnapshot(address).draftId;
    carryComposerDraft(address, clone);
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(clone).content).toEqual(
      typedDocument("typed"),
    );
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      EMPTY_DOCUMENT,
    );
    expect(host.retracts).toEqual(mode === "replica" ? [id] : []);
    expect(host.deletes).toEqual([]);
  },
);

it.each([false, true])(
  "protects the sibling quote from a host echo (failed detach handoff %s)",
  async (failed) => {
    const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
    const sibling = await harness.openRenderer(main, ledger, "w1");
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bindSource(editor);
    const before = editor.composer.readComposerDraftSnapshot(address);
    if (before.draftId === null) throw new Error("missing source");
    const quoted = typedDocument("typed with a quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    if (failed) {
      const write = bridge.setItem.bind(bridge);
      const spy = vi
        .spyOn(bridge, "setItem")
        .mockImplementation((request) =>
          request.edit?.operation?.kind === "composer-detach"
            ? Promise.reject(new Error("lost detach write"))
            : write(request),
        );
      harness.cleanup.push(() => spy.mockRestore());
    }
    await editor.mirror.submitComposerDraft(address);
    const { composerDocument } =
      await import("../../drafts/__tests__/draft-listing-test-support");
    const echo = composerDocument(before.draftId, 1, address);
    if (echo.kind !== "chat-composer") throw new Error("expected chat");
    await editor.mirror.applyIncomingDraftDocument({
      ...echo,
      ownerHostId: identity.hostId,
      portable: { ...echo.portable, content: before.content },
    });
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      quoted,
    );
    expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
      quoted,
    );
  },
);

it("queues the restored quote on an already connected host after a declined carry", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const { editor } = await openCarryEditor(main, ledger);
  bindSource(editor);
  const host = await connectedHost(editor);
  await host.session.flush(null);
  await main.flush();
  const id = editor.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing source");
  const sent = host.upserts.length;
  const sibling = await harness.openRenderer(main, ledger, "w1");
  const quoted = typedDocument("typed with a quote");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  await editor.mirror.submitComposerDraft(address);
  expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  await act(() => host.session.flush(null));
  expect(host.upserts.slice(sent)).toMatchObject([
    { draftId: id, portable: { content: quoted } },
  ]);
  expect(host.deletes).toEqual([]);
});

it("publishes the latest sibling quote when the declined carry reply arrives late", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const sibling = await harness.openRenderer(main, ledger, "w1");
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bindSource(editor);
  const id = editor.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing source");
  const store = sibling.composer.useComposerDraftStore.getState();
  store.replaceDraft(address, typedDocument("quoted"), null);
  await main.flush();
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  const submitted = editor.mirror.submitComposerDraft(address);
  await parked;
  const newer = typedDocument("quoted twice");
  store.replaceDraft(address, newer, null);
  await main.flush();
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await submitted;
  await main.flush();
  const host = await connectedHost(editor);
  await act(() => host.session.flush(null));
  await main.flush();
  expect(host.upserts).toMatchObject([
    { draftId: id, portable: { content: newer } },
  ]);
  const reader = await harness.openRenderer(main, ledger, "w3");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    newer,
  );
});

it.each(["typing", "clear", "sibling quote"])(
  "keeps later %s when the detach handoff fails",
  async (action) => {
    const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
    const sibling = await harness.openRenderer(main, ledger, "w1");
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bindSource(editor);
    const failure = Promise.withResolvers<never>();
    const write = bridge.setItem.bind(bridge);
    const spy = vi
      .spyOn(bridge, "setItem")
      .mockImplementation((request) =>
        request.edit?.operation?.kind === "composer-detach"
          ? failure.promise
          : write(request),
      );
    harness.cleanup.push(() => spy.mockRestore());
    const submitted = editor.mirror.submitComposerDraft(address);
    const expected =
      action === "clear" ? EMPTY_DOCUMENT : typedDocument(action);
    if (action === "typing") {
      editor.composer.useComposerDraftStore
        .getState()
        .setSnapshot(address, expected, null);
      editor.composer.recordComposerAuthoredEdit(address);
    } else if (action === "sibling quote") {
      sibling.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, expected, null);
    } else {
      await main.service.clear({ requestId: "after-carry" });
    }
    await main.flush();
    failure.reject(new Error("lost detach write"));
    await submitted;
    await main.flush();
    expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
      expected,
    );
    const reopened = await harness.openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(expected);
  },
);

it("leaves newer typing alone when the declined carry reply arrives late", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const sibling = await harness.openRenderer(main, ledger, "w1");
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bindSource(editor);
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, typedDocument("quoted"), null);
  await main.flush();
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  const submitted = editor.mirror.submitComposerDraft(address);
  await parked;
  const newer = typedDocument("new typing");
  editor.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, newer, null);
  editor.composer.recordComposerAuthoredEdit(address);
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await submitted;
  await main.flush();
  expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
    newer,
  );
});

it("holds the host delete until the clone and detach reach disk", async () => {
  let fail = false;
  const { main, ledger } = await openSavedSource(
    {
      ...nodeDesktopStateFs,
      rename: async (from, to) => {
        if (fail && to.endsWith(COMPOSER_FILE))
          throw Object.assign(new Error("disk unavailable"), { code: "EIO" });
        await nodeDesktopStateFs.rename(from, to);
      },
    },
    false,
  );
  const editor = await harness.openRenderer(main, ledger, "w1");
  bindSource(editor);
  const host = await connectedHost(editor);
  await main.flush();
  const { carryComposerDraft } =
    await import("../../drafts/carry-composer-draft");
  const clone = { ...address, chatId: "clone" };
  fail = true;
  carryComposerDraft(address, clone);
  expect(editor.composer.readComposerDraftSnapshot(clone).content).toEqual(
    typedDocument("typed"),
  );
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w2");
  expect(
    sibling.composer.composerSubmittedDraftDeleteIsPending(
      `draft-${address.chatId}`,
    ),
  ).toBe(false);
  const other = await connectedHost(sibling);
  expect(await savedKeys(main)).toEqual([key(address.chatId)]);
  expect([...host.deletes, ...other.deletes]).toEqual([]);
  const store = editor.composer.useComposerDraftStore.getState();
  for (const text of ["a", "ab"]) {
    store.setSnapshot(address, typedDocument(text), null);
    editor.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
      typedDocument(text),
    );
  }
  fail = false;
  await main.flush();
  expect(await savedKeys(main)).toEqual(
    [key(clone.chatId), key(address.chatId)].sort(),
  );
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    typedDocument("ab"),
  );
  expect(host.deletes).toEqual([`draft-${address.chatId}`]);
});

it("keeps the mounted editor's empty caret local when another window changed the saved draft", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const sibling = await harness.openRenderer(main, ledger, "w1");
  const { editor, bridge } = await openCarryEditor(main, ledger);
  const view = await mountSourceEditor();
  const quoted = typedDocument("typed with a quote");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
    typedDocument("typed"),
  );
  bridge.holdReplies = true;
  let submitted: Promise<void> | undefined;
  await act(async () => {
    submitted = editor.mirror.submitComposerDraft(address);
    await main.flush();
  });
  act(() => {
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 1)),
    );
  });
  await main.flush();
  bridge.holdReplies = false;
  await act(async () => {
    bridge.releaseReplies();
    await submitted;
    await main.flush();
  });
  const reader = await harness.openRenderer(main, ledger, "w3");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
});

it("keeps Send invalid after a third window types into the empty source", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const notices = holdComposerProjections(main, "w1");
  const reader = await harness.openRenderer(main, ledger, "w1");
  const intent = reader.composer.readComposerDraftSnapshot(address);
  const other = await harness.openRenderer(main, ledger, "w2");
  bindSource(other);
  notices.hold();
  await other.mirror.submitComposerDraft(address);
  await main.flush();
  const throughClear = notices.count();
  const writer = await harness.openRenderer(main, ledger, "w3");
  const nextId = authorSource(writer);
  await main.flush();
  notices.deliver(throughClear);
  expect(reader.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  notices.release();
  const replacement = reader.composer.readComposerDraftSnapshot(address);
  expect(replacement.draftId).toBe(nextId);
  expect(replacement.resetEpoch).toBeGreaterThan(intent.resetEpoch);
});

it("retains the account on a legacy fork retract across restart", async () => {
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(address.chatId)]: caretOnlyRow(address.chatId, {
          draftId: "offline-fork",
          content: typedDocument("fork"),
          revision: 1,
          supersedes: "legacy-composer-chat",
        }),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
    nodeDesktopStateFs,
  );
  const editor = await harness.openRenderer(main, ledger, "w1");
  bindSource(editor);
  await editor.mirror.submitComposerDraft(address);
  await main.flush();
  await ledger.close();
  await main.quit();
  const session = new DesktopStateTestAuthSession();
  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    session,
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const reopened = await LandingSendsTestMain.attachWithDraftAccount(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
    session,
  );
  harness.retirements = reopened;
  restarted.setSignedIn("account-b", "b@example.test");
  const reader = await harness.openRenderer(restarted, reopened, "w2");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const original = useAuthStore.getState();
  useAuthStore.setState({
    contextMetadata: { userId: "account-b", username: "second" },
  });
  const other = await connectedHost(reader);
  expect(other.retracts).toEqual([]);
  const ancestor = legacyComposerDraftId("chat");
  expect(reader.composer.pendingSubmittedDraftDelete(ancestor)).toEqual({
    accountId: identity.userId,
    hostId: identity.hostId,
    retract: true,
  });
  reader.mirror.releaseDraftMirrorSession(identity.hostId);
  restarted.setSignedIn(identity.userId, "a@example.test");
  useAuthStore.setState(original);
  const owner = await connectedHost(reader);
  expect(owner.retracts).toEqual([ancestor]);
});

it("keeps the source delete with the cloning account across a delayed answer and reconnect", async () => {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { editor, bridge } = await openCarryEditor(main, ledger);
  bindSource(editor);
  const id = authorSource(editor);
  await main.flush();
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  const submitted = editor.mirror.submitComposerDraft(address);
  await main.flush();
  await parked;
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const original = useAuthStore.getState();
  main.setSignedIn("account-b", "b@example.test");
  useAuthStore.setState({
    contextMetadata: { userId: "account-b", username: "second" },
  });
  const switched = await connectedHost(editor);
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await submitted;
  await main.flush();
  await switched.session.refresh();
  expect(switched.deletes).toEqual([]);
  expect(editor.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(true);
  editor.mirror.releaseDraftMirrorSession(identity.hostId);
  main.setSignedIn(identity.userId, "a@example.test");
  useAuthStore.setState(original);
  const back = await connectedHost(editor);
  expect(back.deletes).toEqual([id]);
});

it("invalidates an outstanding Send when a sibling carries the draft", async () => {
  const { main, renderer, ledger } = await openChatWithMainAuth(harness);
  authorSource(renderer);
  await main.flush();
  const intent = renderer.composer.readComposerDraftSnapshot(address);
  const sibling = await harness.openRenderer(main, ledger, "w2");
  bindSource(sibling);
  await sibling.mirror.submitComposerDraft(address);
  await main.flush();
  expect(
    renderer.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  renderer.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, typedDocument("new message"), null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const next = renderer.composer.readComposerDraftSnapshot(address);
  expect(next.content).toEqual(typedDocument("new message"));
  expect(next.resetEpoch).not.toBe(intent.resetEpoch);
});

it.each([true, false])(
  "ignores a delayed host delete after a new quote (already synced in editor %s)",
  async (synced) => {
    const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
    const editor = await harness.openRenderer(main, ledger, "w1");
    bindSource(editor);
    if (synced) await connectedHost(editor);
    await main.flush();
    const notices = holdComposerProjections(main, "w2");
    const sibling = await harness.openRenderer(main, ledger, "w2");
    bindSource(sibling);
    const host = await connectedHost(sibling);
    await main.flush();
    const id = sibling.composer.readComposerDraftSnapshot(address).draftId;
    if (id === null) throw new Error("missing source");
    expect(sibling.composer.composerDraftIsDirty(id)).toBe(false);
    notices.hold();
    await editor.mirror.submitComposerDraft(address);
    await main.flush();
    expect(
      editor.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    const quoted = typedDocument("new quote");
    editor.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    const fresh = editor.composer.readComposerDraftSnapshot(address).draftId;
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(id);
    host.emitDelete(id, 5);
    expect(
      sibling.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    await main.flush();
    // A new idless edit based on that stale clear must also leave the
    // replacement alone.
    addNote(sibling);
    await main.flush();
    notices.release();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      quoted,
    );
  },
);

function browserNote() {
  const { payload } = createStubBrowserAnnotationPayloadFor({
    annotationId: "new-note",
    tabId: "tab",
    sessionId: "session",
    comment: "new note",
  });
  return {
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
    imageFileName: "note.png",
  } as const;
}

function addNote(renderer: Renderer) {
  renderer.composer.useComposerDraftStore
    .getState()
    .addBrowserAnnotation(address, browserNote());
}

it.each([true, false])(
  "checks an annotation-only source before removal (sibling quoted %s)",
  async (changed) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    addNote(renderer);
    await main.flush();
    const sibling = await harness.openRenderer(main, ledger, "w2");
    const { carryComposerDraft } =
      await import("../../drafts/carry-composer-draft");
    expect(
      sibling.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    const quoted = typedDocument("keep my quote");
    if (changed) {
      renderer.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, quoted, null);
      await main.flush();
    }
    const clone = { ...address, chatId: "clone" };
    carryComposerDraft(address, clone);
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(
      reader.composer.readComposerDraftSnapshot(clone).browserAnnotations,
    ).toMatchObject([{ annotationId: "new-note" }]);
    const source = reader.composer.readComposerDraftSnapshot(address);
    expect(source.content).toEqual(changed ? quoted : EMPTY_DOCUMENT);
    expect(source.browserAnnotations).toHaveLength(changed ? 1 : 0);
  },
);

it.each(["annotation", "quote"])(
  "saves a new %s without a keystroke after a carry",
  async (kind) => {
    const { main, renderer, ledger } = await openChatWithMainAuth(harness);
    bindSource(renderer);
    const id = authorSource(renderer);
    await main.flush();
    await renderer.mirror.submitComposerDraft(address);
    await main.flush();
    const store = renderer.composer.useComposerDraftStore.getState();
    if (kind === "annotation") {
      addNote(renderer);
    } else {
      store.replaceDraft(address, typedDocument("new quote"), null);
    }
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w2");
    const row = reopened.composer.readComposerDraftSnapshot(address);
    expect(reopened.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
      true,
    );
    if (kind === "annotation")
      expect(row.browserAnnotations).toMatchObject([
        { annotationId: "new-note" },
      ]);
    else expect(row.content).toEqual(typedDocument("new quote"));
  },
);

it.each([false, true])(
  "owes a new delete after a late sibling create (sessions released %s)",
  async (closed) => {
    const { main, renderer, ledger } = await openChatWithMainAuth(harness);
    const live = new Map<string, DraftDocument>();
    async function connect(editor: Renderer) {
      const host = mountSharedEchoHost(editor, identity.hostId, live);
      harness.cleanup.push(() =>
        editor.mirror.releaseDraftMirrorSession(identity.hostId),
      );
      await host.subscribed;
      await host.session.refresh();
      bindSource(editor);
      return host;
    }
    const writer = await connect(renderer);
    const pending = writer.parkUpsert();
    const id = authorSource(renderer);
    const uploading = writer.session.flush([id]);
    await pending.sent;
    await main.flush();
    const sibling = await harness.openRenderer(main, ledger, "w2");
    const other = await connect(sibling);
    await sibling.mirror.submitComposerDraft(address);
    await main.flush();
    expect(other.deletes).toEqual([id]);
    expect(live.has(id)).toBe(false);
    if (closed) {
      renderer.mirror.releaseDraftMirrorSession(identity.hostId);
      sibling.mirror.releaseDraftMirrorSession(identity.hostId);
    }
    pending.finish();
    await uploading;
    await main.flush();
    expect(live.has(id)).toBe(true);
    await ledger.close();
    await main.quit();
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await harness.openRenderer(restarted, reopened, "w3");
    await connect(reader);
    expect(
      reader.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    const delivery = reopened
      .view()
      .deliveries.find((entry) => entry.draftId === id);
    if (!delivery?.deleteTarget) throw new Error("missing late create receipt");
    reader.port.acknowledgeLandingDeliveries(delivery.revision, [id]);
    expect(
      await reader.mirror.deleteDeliveredLandingDraft(
        delivery.deleteTarget,
        id,
        null,
      ),
    ).toBe("deleted");
    reader.port.confirmDeliveredLandingDraftDelete(
      id,
      delivery.revision,
      delivery.deleteTarget,
    );
    expect(live.has(id)).toBe(false);
    expect(
      reopened
        .view()
        .deliveries.some(
          (entry) => entry.draftId === id && entry.deleteTarget !== null,
        ),
    ).toBe(false);
  },
);

it("waits for a dispatched create before deleting the source", async () => {
  const { main, renderer } = await openChatWithMainAuth(harness);
  const host = await connectedHost(renderer);
  bindSource(renderer);
  const pending = host.parkUpsert();
  const id = authorSource(renderer);
  const upload = host.session.flush([id]);
  const waiter = await pending.sent;
  await main.flush();
  const submitted = renderer.mirror.submitComposerDraft(address);
  await main.flush();
  expect(waiter.aborted).toBe(false);
  expect(host.deletes).toEqual([]);
  pending.finish();
  await upload;
  await submitted;
  expect(host.deletes).toEqual([id]);
});

it("blocks a sibling's collected upload even after the delete receipt is settled", async () => {
  const { main, renderer, ledger } = await openChatWithMainAuth(harness);
  const host = await connectedHost(renderer);
  const id = authorSource(renderer);
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const otherHost = await connectedHost(sibling);
  bindSource(sibling);
  const release = await holdUpload(otherHost.session, id);
  bindSource(renderer);
  await renderer.mirror.submitComposerDraft(address);
  await main.flush();
  expect(host.deletes).toEqual([id]);
  expect(renderer.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
    false,
  );
  await release();
  await main.flush();
  expect(otherHost.upserts).toEqual([]);
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it.each([false, true])(
  "deletes the admitted successor before its projection arrives (lost reply %s)",
  async (lost) => {
    const { main, ledger } = await launchOverSeededFile(
      {
        drafts: {},
        pendingSubmittedDraftDeletes: NO_FENCES,
        draftSlotsByAddress: {
          [key(address.chatId)]: { draftId: "successor", used: false },
        },
      },
      null,
      nodeDesktopStateFs,
    );
    const { editor, bridge } = await openCarryEditor(main, ledger);
    const host = await connectedHost(editor);
    bindSource(editor);
    bridge.holdReplies = true;
    const parked = bridge.replyParked();
    if (lost) ledger.loseNextReply("w2", "author-draft");
    const provisional = authorSource(editor);
    await parked;
    await main.flush();
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const admitted =
      sibling.composer.readComposerDraftSnapshot(address).draftId;
    expect(admitted).toBe("successor");
    expect(provisional).not.toBe(admitted);
    const submitted = editor.mirror.submitComposerDraft(address);
    await main.flush();
    const offline = await harness.openRenderer(main, ledger, "w4");
    expect(offline.composer.pendingSubmittedDraftDelete("successor")).toEqual({
      accountId: identity.userId,
      hostId: identity.hostId,
      retract: false,
    });
    bridge.holdReplies = false;
    bridge.releaseReplies();
    await submitted;
    expect(host.deletes).toEqual(["successor"]);
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w5");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);

it.each([false, true])(
  "preserves typing in a stale sibling after a carry (prior Send %s)",
  async (priorSend) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    bindSource(renderer);
    const id = authorSource(renderer);
    await main.flush();
    const release = parkComposerProjection(main, "w2");
    const sibling = await harness.openRenderer(main, ledger, "w2");
    if (priorSend) {
      const sending = await harness.openRenderer(main, ledger, "sender");
      dispatchCaptured(sending);
      await main.flush();
      authorSource(renderer);
      await main.flush();
    }
    const carried =
      renderer.composer.readComposerDraftSnapshot(address).draftId;
    if (carried === null) throw new Error("expected a source to carry");
    await renderer.mirror.submitComposerDraft(address);
    await main.flush();
    expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
      id,
    );
    const content = typedDocument("typed more");
    sibling.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, content, null);
    sibling.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    release();
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    const row = reopened.composer.readComposerDraftSnapshot(address);
    expect(row.content).toEqual(content);
    if (row.draftId === null || row.draftId === id)
      throw new Error("expected a new editable draft");
    expect(row.draftId).not.toBe(carried);
    expect(ledger.store.retiredState(carried)).toBe("retired");
    await expectUpsert(reopened, row.draftId, content);
  },
);

it.each(["confirm", "restart"] as const)(
  "keeps the consumed successor of a pending Send detached on %s",
  async (step) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    const original = authorSource(renderer);
    await main.flush();
    const release = parkComposerProjection(main, "w2");
    const sending = await harness.openRenderer(main, ledger, "w2");
    const content = typedDocument("newer text");
    renderer.composer.useComposerDraftStore
      .getState()
      .setSnapshot(address, content, null);
    renderer.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    const messageId = dispatchCaptured(sending);
    release();
    await main.flush();
    const editor = await harness.openRenderer(main, ledger, "w3");
    const kept = editor.composer.readComposerDraftSnapshot(address);
    expect(kept.content).toEqual(content);
    if (kept.draftId === null || kept.draftId === original)
      throw new Error("expected a kept successor");
    bindSource(editor);
    await editor.mirror.submitComposerDraft(address);
    await main.flush();
    expect(
      editor.composer.composerSubmittedDraftDeleteIsPending(kept.draftId),
    ).toBe(true);
    if (step === "confirm") {
      sending.session.callbacks().onMessageDeliveryChanged({
        ...base,
        kind: "messageDeliveryChanged",
        delivery: {
          messageId,
          revision: 1,
          state: {
            phase: "started",
            turnId: "turn",
            assistantMessageId: "answer",
          },
          worktreeIntent: null,
        },
      });
      await main.flush();
      expect(ledger.view().deliveries).toContainEqual(
        expect.objectContaining({ draftId: original }),
      );
      return;
    }
    await ledger.close();
    await main.quit();
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    await restarted.flush();
    const reader = await harness.openRendererBeforeSnapshot(
      restarted,
      reopened,
      "w4",
      null,
    );
    expect(
      reader.port.readDesktopChatDraftTakes(identity.userId),
    ).toMatchObject([{ messageId, resumed: true }]);
    expect(
      reader.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    const nextId = authorSource(reader);
    expect(nextId).not.toBe(kept.draftId);
    await restarted.flush();
    const next = await harness.openRenderer(restarted, reopened, "w5");
    expect(next.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: nextId,
      content: typedDocument("typed"),
    });
  },
);

it("saves a new annotation after a host delete without another keystroke", async () => {
  const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
  const editor = await harness.openRenderer(main, ledger, "w1");
  bindSource(editor);
  const host = await connectedHost(editor);
  await main.flush();
  const id = editor.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing source");
  expect(editor.composer.composerDraftIsDirty(id)).toBe(false);
  host.emitDelete(id, 5);
  expect(editor.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  await main.flush();
  addNote(editor);
  await main.flush();
  const reader = await harness.openRenderer(main, ledger, "w2");
  expect(
    reader.composer.readComposerDraftSnapshot(address).browserAnnotations,
  ).toMatchObject([{ annotationId: "new-note" }]);
});

it.each(["caret", "ack", "echo", "refresh", "annotation"])(
  "keeps a sibling quote across stale %s metadata before cloning",
  async (kind) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    bindSource(renderer);
    ledger.loseNextReply("w1", "author-draft");
    const id = authorSource(renderer);
    await main.flush();
    const before = renderer.composer.readComposerDraftSnapshot(address);
    expect(before.draftEditId).toBeDefined();
    if (kind === "echo" || kind === "refresh") {
      renderer.composer.composerDraftRememberSynced(
        id,
        1,
        before.generation,
        identity.hostId,
      );
      await main.flush();
      expect(renderer.composer.composerDraftIsDirty(id)).toBe(false);
    }
    const sibling = await harness.openRenderer(main, ledger, "w2");
    const quoted = typedDocument("new quote");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    expect(
      renderer.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(typedDocument("typed"));
    if (kind === "caret")
      renderer.composer.useComposerDraftStore
        .getState()
        .setSelection(address, { from: 3, to: 3 }, identity.hostId);
    else if (kind === "echo" || kind === "refresh") {
      const { composerDocument } =
        await import("../../drafts/__tests__/draft-listing-test-support");
      const echo = composerDocument(id, 2, address);
      if (echo.kind !== "chat-composer") throw new Error("expected chat");
      await renderer.mirror.applyIncomingDraftDocument({
        ...echo,
        ownerHostId: identity.hostId,
        portable: {
          ...echo.portable,
          content:
            kind === "refresh"
              ? typedDocument("older host text")
              : before.content,
        },
      });
      expect(
        renderer.composer.readComposerDraftSnapshot(address).hostRevision,
      ).toBe(2);
    } else if (kind === "annotation") addNote(renderer);
    else
      renderer.composer.composerDraftRememberSynced(
        id,
        1,
        before.generation,
        identity.hostId,
      );
    await main.flush();
    await renderer.mirror.submitComposerDraft(address);
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
      quoted,
    );
    if (kind === "annotation")
      expect(
        reader.composer.readComposerDraftSnapshot(address).browserAnnotations,
      ).toMatchObject([{ annotationId: "new-note" }]);
    expect(reader.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
      false,
    );
  },
);

it("keeps a quote dirty when an earlier upload finishes after the lost reply projection", async () => {
  const { main, ledger } = await openChatWithMainAuth(harness);
  const { editor, bridge } = await openCarryEditor(main, ledger);
  const host = await connectedHost(editor);
  bindSource(editor);
  const pending = host.parkUpsert();
  bridge.holdReplies = true;
  const parked = bridge.replyParked();
  ledger.loseNextReply("w2", "author-draft");
  const id = authorSource(editor);
  const upload = host.session.flush([id]);
  await pending.sent;
  await parked;
  await main.flush();
  const copier = await harness.openRenderer(main, ledger, "w3");
  bindSource(copier);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const quoted = typedDocument("typed with a quote");
  editor.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  await copier.mirror.submitComposerDraft(address);
  bridge.holdReplies = false;
  bridge.releaseReplies();
  await main.flush();
  pending.finish();
  await upload;
  await main.flush();
  expect(host.upserts).toHaveLength(1);
  const reader = await harness.openRenderer(main, ledger, "w4");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  expect(reader.composer.composerDraftIsDirty(id)).toBe(true);
  await host.session.flush(null);
  expect(host.upserts.at(-1)).toMatchObject({
    draftId: id,
    portable: { content: quoted },
  });
});

it.each([true, false])(
  "keeps a sibling quote during a delayed decline (remove note %s)",
  async (remove) => {
    const { main, ledger } = await openSavedSource(nodeDesktopStateFs, false);
    const sibling = await harness.openRenderer(main, ledger, "w1");
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bindSource(editor);
    const quoted = typedDocument("quoted");
    sibling.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    await main.flush();
    bridge.holdReplies = true;
    const parked = bridge.replyParked();
    const submitted = editor.mirror.submitComposerDraft(address);
    await parked;
    addNote(editor);
    await main.flush();
    if (remove) {
      editor.composer.useComposerDraftStore
        .getState()
        .removeBrowserAnnotation(address, "new-note");
      await main.flush();
    }
    bridge.holdReplies = false;
    bridge.releaseReplies();
    await submitted;
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w3");
    for (const client of [reader, editor]) {
      const row = client.composer.readComposerDraftSnapshot(address);
      if (remove) expect(row.browserAnnotations).toHaveLength(0);
      expect(row.content).toEqual(quoted);
      if (!remove)
        expect(row.browserAnnotations).toMatchObject([
          { annotationId: "new-note" },
        ]);
    }
  },
);

it("keeps an unrelated quote dirty when a clone projects it over an in-flight upload", async () => {
  const other = { ...address, chatId: "other" };
  const { main, ledger } = await launchOverSeededFile(
    {
      drafts: {
        [key(address.chatId)]: typedRow(address.chatId, "old"),
        [key(other.chatId)]: typedRow(other.chatId, "move this"),
      },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
    nodeDesktopStateFs,
  );
  const writer = await harness.openRenderer(main, ledger, "w1");
  const host = await connectedHost(writer);
  bindSource(writer);
  const id = writer.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing original");
  const pending = host.parkUpsert();
  const upload = host.session.flush([id]);
  await pending.sent;
  const sibling = await harness.openRenderer(main, ledger, "w2");
  const quoted = typedDocument("new quote");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  const { carryComposerDraft } =
    await import("../../drafts/carry-composer-draft");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  carryComposerDraft(other, { ...address, chatId: "clone" });
  await main.flush();
  expect(writer.composer.readComposerDraftSnapshot(other).draftId).toBeNull();
  expect(writer.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  pending.finish();
  await upload;
  await main.flush();
  expect(host.upserts).toMatchObject([
    { draftId: id, portable: { content: typedDocument("old") } },
  ]);
  const reader = await harness.openRenderer(main, ledger, "w3");
  expect(reader.composer.composerDraftIsDirty(id)).toBe(true);
  await host.session.flush(null);
  expect(host.upserts.at(-1)).toMatchObject({
    draftId: id,
    portable: { content: quoted },
  });
});

it.each(["account", "host"])(
  "rejects a late listing from a different publishing %s than the pending carry",
  async (change) => {
    const { main, ledger, renderer } = await openChatWithMainAuth(harness);
    const id = authorSource(renderer);
    await main.flush();
    expect(
      renderer.port.admitDesktopDraftPublication(id, {
        hostId: identity.hostId,
        accountId: identity.userId,
      }),
    ).toBe(true);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const original = useAuthStore.getState();
    const accountId = change === "account" ? "account-b" : identity.userId;
    const hostId = change === "host" ? "host-b" : identity.hostId;
    const second = {
      contextMetadata: { userId: accountId, username: "second" },
    };
    main.setSignedIn(accountId, "b@example.test");
    useAuthStore.setState(second);
    renderer.mirror.bindComposerDraftHost(address, hostId);
    harness.cleanup.push(() =>
      renderer.mirror.unbindComposerDraftHost(address, hostId),
    );
    await renderer.mirror.submitComposerDraft(address);
    await main.flush();
    expect(renderer.composer.pendingSubmittedDraftDelete(id)).toMatchObject({
      hostId,
      accountId,
      retract: false,
    });
    main.setSignedIn(identity.userId, "a@example.test");
    useAuthStore.setState(original);
    const { composerDocument } =
      await import("../../drafts/__tests__/draft-listing-test-support");
    const row = {
      ...composerDocument(id, 2, address),
      ownerHostId: identity.hostId,
    };
    const earlier = mountSharedEchoHost(
      renderer,
      identity.hostId,
      new Map([[id, row]]),
    );
    harness.cleanup.push(() =>
      renderer.mirror.releaseDraftMirrorSession(identity.hostId),
    );
    await earlier.subscribed;
    await earlier.session.refresh();
    await main.flush();
    expect(earlier.deletes).toEqual([]);
    expect(
      ledger.view().deliveries.filter((entry) => entry.draftId === id),
    ).toEqual([]);
    renderer.mirror.releaseDraftMirrorSession(identity.hostId);
    main.setSignedIn(accountId, "b@example.test");
    useAuthStore.setState(second);
    const owner = mountEchoHost(renderer, hostId);
    harness.cleanup.push(() =>
      renderer.mirror.releaseDraftMirrorSession(hostId),
    );
    await owner.subscribed;
    await owner.session.refresh();
    await main.flush();
    expect(owner.deletes).toEqual([id]);
    const reader = await harness.openRenderer(main, ledger, "w2");
    expect(reader.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
      false,
    );
  },
);

it("does not settle a carry on another host's tombstone", async () => {
  const { main, ledger, renderer } = await openChatWithMainAuth(harness);
  bindSource(renderer);
  const id = authorSource(renderer);
  await main.flush();
  await renderer.mirror.submitComposerDraft(address);
  await main.flush();
  expect(renderer.composer.pendingSubmittedDraftDelete(id)?.hostId).toBe(
    identity.hostId,
  );
  const other = mountEchoHost(renderer, "other-host");
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession("other-host"),
  );
  await other.subscribed;
  await other.session.refresh();
  other.emitDelete(id, 5);
  await main.flush();
  const reader = await harness.openRenderer(main, ledger, "w2");
  expect(reader.composer.pendingSubmittedDraftDelete(id)?.hostId).toBe(
    identity.hostId,
  );
  const owner = await connectedHost(renderer);
  expect(owner.deletes).toEqual([id]);
});

it("publishes the restored sibling quote after an earlier upload was dispatched", async () => {
  const { main, ledger, renderer } = await openChatWithMainAuth(harness);
  const host = await connectedHost(renderer);
  bindSource(renderer);
  // Park before typing, since the test host uses a zero-delay debounce.
  const pending = host.parkUpsert();
  const id = authorSource(renderer);
  const upload = host.session.flush([id]);
  await pending.sent;
  expect(host.upserts).toHaveLength(1);
  await main.flush();
  const sibling = await harness.openRenderer(main, ledger, "w2");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const quoted = typedDocument("typed with a quote");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, quoted, null);
  await main.flush();
  await renderer.mirror.submitComposerDraft(address);
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  pending.finish();
  await upload;
  await main.flush();
  expect(renderer.composer.composerDraftIsDirty(id)).toBe(true);
  await host.session.flush(null);
  expect(host.upserts.at(-1)).toMatchObject({
    draftId: id,
    portable: { content: quoted },
  });
  await main.flush();
  const reader = await harness.openRenderer(main, ledger, "w3");
  expect(reader.composer.readComposerDraftSnapshot(address).content).toEqual(
    quoted,
  );
  expect(reader.composer.composerDraftIsDirty(id)).toBe(false);
});

async function blockedRecovery(source: string, file: string) {
  let blocked = true;
  const result = await launchOverSeededFile(
    {
      drafts: { [key(address.chatId)]: source },
      pendingSubmittedDraftDeletes: NO_FENCES,
      draftSlotsByAddress: NO_FENCES,
    },
    null,
    {
      ...nodeDesktopStateFs,
      readFile: (path) =>
        blocked && path.endsWith("/" + file)
          ? Promise.reject(
              Object.assign(new Error("cannot read"), { code: "EACCES" }),
            )
          : nodeDesktopStateFs.readFile(path),
    },
  );
  return {
    ...result,
    recover: async () => {
      blocked = false;
      await result.main.flush();
    },
  };
}

it.each([COMPOSER_FILE, "import.json"])(
  "allows a recovered annotation-only draft to move after a lost reply reading %s",
  async (file) => {
    const { main, ledger, recover } = await blockedRecovery(
      caretOnlyRow(address.chatId, {
        draftId: null,
        revision: 1,
        browserAnnotations: [browserNote()],
      }),
      file,
    );
    const { editor } = await openCarryEditor(main, ledger);
    bindSource(editor);
    ledger.loseNextReply("w2", "author-draft");
    authorSource(editor);
    const first = await import("../../drafts/carry-composer-draft");
    first.carryComposerDraft(address, { ...address, chatId: "first" });
    await main.flush();
    await recover();
    const reader = await harness.openRenderer(main, ledger, "w3");
    expect(reader.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: null,
      browserAnnotations: [{ annotationId: "new-note" }],
    });
    bindSource(reader);
    const second = await import("../../drafts/carry-composer-draft");
    const clone = { ...address, chatId: "second" };
    second.carryComposerDraft(address, clone);
    await main.flush();
    const reopened = await harness.openRenderer(main, ledger, "w4");
    expect(
      reopened.composer.readComposerDraftSnapshot(clone).browserAnnotations,
    ).toMatchObject([{ annotationId: "new-note" }]);
    expect(
      reopened.composer.readComposerDraftSnapshot(address).browserAnnotations,
    ).toEqual([]);
  },
);

it.each([
  { later: "unchanged", source: "text" },
  { later: "quote", source: "text" },
  { later: "typing", source: "text" },
  { later: "quote", source: "note" },
  { later: "quote", source: "same ID" },
  { later: "unchanged", source: "ledger" },
])(
  "checks a delayed confirmed write after file recovery ($source, $later)",
  async ({ later, source }) => {
    const { main, ledger, recover } = await blockedRecovery(
      source === "note"
        ? caretOnlyRow(address.chatId, {
            draftId: null,
            revision: 1,
            browserAnnotations: [browserNote()],
          })
        : typedRow(address.chatId, "on disk"),
      source === "ledger" ? "import.json" : COMPOSER_FILE,
    );
    const { editor, bridge } = await openCarryEditor(main, ledger);
    bindSource(editor);
    if (source === "same ID") {
      const { composerDocument } =
        await import("../../drafts/__tests__/draft-listing-test-support");
      editor.composer.applyComposerHostDocument({
        ...composerDocument(`draft-${address.chatId}`, 1, address),
        ownerHostId: identity.hostId,
      });
    }
    const write = bridge.setItem.bind(bridge);
    const gate = Promise.withResolvers<void>();
    let delayed = false;
    const spy = vi.spyOn(bridge, "setItem").mockImplementation((request) => {
      if (
        request.edit?.fields.some(
          (field) =>
            field.kind === "set" &&
            field.path[1] === key(address.chatId) &&
            typeof field.value === "string" &&
            field.value.includes('"draftEditId":'),
        )
      ) {
        delayed = true;
        return gate.promise.then(() => write(request));
      }
      return write(request);
    });
    harness.cleanup.push(() => spy.mockRestore());
    const id = authorSource(editor);
    await main.flush();
    expect(delayed).toBe(true);
    await recover();
    const sibling = await harness.openRenderer(main, ledger, "w3");
    const store = sibling.composer.useComposerDraftStore.getState();
    const newer = typedDocument("newer");
    if (later === "quote") store.replaceDraft(address, newer, null);
    if (later === "typing") {
      store.setSnapshot(address, newer, null);
      sibling.composer.recordComposerAuthoredEdit(address);
    }
    await main.flush();
    gate.resolve();
    await Promise.resolve();
    await main.flush();
    const reader = await harness.openRenderer(main, ledger, "w4");
    const restored = reader.composer.readComposerDraftSnapshot(address);
    expect(restored.content).toEqual(
      later === "unchanged" ? typedDocument("typed") : newer,
    );
    if (later === "unchanged") {
      expect(restored.draftId).toBe(id);
      bindSource(reader);
      await reader.mirror.submitComposerDraft(address);
      await main.flush();
      expect(reader.composer.pendingSubmittedDraftDelete(id)?.hostId).toBe(
        identity.hostId,
      );
    }
  },
);
