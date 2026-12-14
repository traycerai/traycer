import { v4 as uuidv4 } from "uuid";
import { persistKey } from "@/lib/persist";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { setMobileApp } from "@/lib/mobile-app";
import {
  pendingSandboxRecoveryDraftId,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxMessage,
} from "@/lib/sandboxes/pending-sandbox-send";
import { saveSandboxDraft } from "@/lib/sandboxes/pending-stage-storage";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { userSignedIn } from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftImageHashes,
  LANDING_DRAFT_PERSIST_KEY,
  landingDraftOpenHere,
  useLandingDraftStore,
  withLandingDraftWrite,
} from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "./pending-send-fixtures";

/**
 * A browser canvas capture on a message that comes back unsent goes to one new
 * whole draft on the web, and to its own chat composer where the installed
 * shells can restore it. The real unrecorded-prompt handoff, landing store,
 * composer store and image store run; only the platform signals are set.
 */

const CHAT_ID = "existing-chat";
const ADDRESS = { epicId: "epic-1", chatId: CHAT_ID };
const SEND_ID = "send-1";
const EMPTY_DOC = { type: "doc" as const, content: [] };
const OCCUPIED_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "keep my newer draft" }],
    },
  ],
};
const ORDINARY_DRAFT_ID = "ordinary-draft";
const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

async function storedImage(seed: number): Promise<string> {
  return putAndEnd(
    landingImageStore.startImageWrite(),
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, seed]),
  );
}

async function canvasRecord(
  annotationId: string,
): Promise<CanvasAnnotationRecord & { imageHash: string }> {
  return {
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "board-1",
      artifactTitle: "Board",
      boardPath: "board.html",
      canvasPage: null,
    },
    capturedAt: 1,
    comment: `Check ${annotationId}`,
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageFileName: "crop.png",
    imageHash: await storedImage(annotationId.length),
    droppedElementCount: 0,
  };
}

async function pageRecord(
  annotationId: string,
): Promise<BrowserAnnotationRecord> {
  const page = {
    tabId: uuidv4(),
    sessionId: uuidv4(),
    origin: "https://example.test",
    pageUrl: "https://example.test/page",
    pageTitle: "Example",
  };
  return {
    kind: "browser-annotation",
    annotationId,
    ...page,
    source: { kind: "browser", ...page },
    capturedAt: 2,
    comment: `Look at ${annotationId}`,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: "page.png",
    imageHash: await storedImage(annotationId.length + 40),
    droppedElementCount: 0,
  };
}

async function ownedMessageSend(
  request: Parameters<typeof pendingSend>[0]["request"],
): Promise<() => void> {
  userSignedIn();
  usePendingSandboxSendStore
    .getState()
    .add(pendingSend({ id: SEND_ID, request }));
  const owner = holdPendingSandboxSendOwnership(SEND_ID);
  expect(await owner.ready).toBe(true);
  return owner.release;
}

function composerAnnotations() {
  return useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
    ?.browserAnnotations;
}

function wholeRows() {
  return useLandingDraftStore
    .getState()
    .drafts.filter((row) => row.wholeDraftAnnotations !== undefined);
}

function installOrdinaryDraft() {
  useLandingDraftStore.getState().installLandingDraft({
    id: ORDINARY_DRAFT_ID,
    content: OCCUPIED_DOC,
    selection: null,
    lastTouchedAt: 5,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
}

function shellIsDesktopWindow(): void {
  Reflect.set(globalThis, "runnerHost", { windows: { windowId: uuidv4() } });
}

beforeEach(() => {
  installFreshIndexedDb();
  localStorage.clear();
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.getState().clearDraft(ADDRESS);
  useComposerDraftStore.getState().replaceDraft(ADDRESS, EMPTY_DOC, null);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        _options: LockOptions,
        callback: () => Promise<void>,
      ) => callback(),
    },
  });
});

afterEach(() => {
  draftRuntimeRegistry.resetForTesting();
  setMobileApp(false);
  Reflect.deleteProperty(globalThis, "runnerHost");
  resetDraftBlobTransportForTests();
  if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
  else Object.defineProperty(navigator, "locks", originalLocks);
});

describe("a canvas-bearing message returned on the web", () => {
  it("saves one whole draft with its text, editable records and every image rooted, and leaves a free chat composer alone", async () => {
    const canvas = await canvasRecord("canvas-one");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });

    const returned = await returnPendingSandboxMessage(SEND_ID, false, true);

    const draftId = pendingSandboxRecoveryDraftId(SEND_ID);
    expect(returned).toEqual({ kind: "landing-draft", draftId });
    const rows = wholeRows();
    expect(rows.map((row) => row.id)).toEqual([draftId]);
    expect(rows[0]).toMatchObject({ closed: true, content: MESSAGE_CONTENT });
    expect(rows[0]?.wholeDraftAnnotations).toEqual([canvas]);
    expect(landingDraftImageHashes(rows[0])).toEqual([canvas.imageHash]);
    expect(landingLiveImageRootHashes().has(canvas.imageHash)).toBe(true);
    expect(composerAnnotations() ?? []).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
    ).toEqual(EMPTY_DOC);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    release();
  });

  it("keeps the resend instructions beside a whole message with a staged branch and a delivery choice", async () => {
    const canvas = await canvasRecord(uuidv4());
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
      deliveryPolicy: "after_safe_point",
      worktreeIntent: {
        entries: [
          {
            kind: "worktree",
            scripts: null,
            workspacePath: "/project",
            repoIdentifier: null,
            isPrimary: true,
            branch: {
              type: "new",
              name: "move-title",
              source: "main",
              carryUncommittedChanges: false,
            },
          },
        ],
      },
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [draft] = wholeRows();
    const rendered = composerDisplayPlainText(draft.content);
    expect(rendered).toContain("Unsent — Your message wasn't sent.");
    expect(rendered).toContain("/project");
    expect(rendered).toContain("move-title");
    expect(rendered).toContain("after the running turn reached a safe point");
    expect(draft.wholeDraftAnnotations).toEqual([canvas]);
  });

  it("carries a mixed canvas and page capture whole, and a restored document image beside them", async () => {
    const canvas = await canvasRecord("canvas-two");
    const page = await pageRecord("page-two");
    const documentHash = await storedImage(99);
    const restoreContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "with a picture" }],
        },
        {
          type: "imageAttachment",
          attrs: {
            id: "document-image",
            hash: documentHash,
            byHashEligible: true,
            mimeType: "image/png",
          },
        },
      ],
    };
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas, page],
      restoreContent,
    });

    await returnPendingSandboxMessage(SEND_ID, false, true);

    const [row] = wholeRows();
    expect(wholeRows()).toHaveLength(1);
    expect(row.wholeDraftAnnotations).toEqual([canvas, page]);
    expect(composerDisplayPlainText(row.content)).toBe(
      composerDisplayPlainText(restoreContent),
    );
    expect(new Set(landingDraftImageHashes(row))).toEqual(
      new Set([canvas.imageHash, page.imageHash, documentHash]),
    );
    for (const hash of landingDraftImageHashes(row))
      expect(landingLiveImageRootHashes().has(hash)).toBe(true);
    release();
  });

  it("keeps the one row, with its records, through a reload, leaving a free composer alone", async () => {
    const canvas = await canvasRecord("canvas-three");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [first] = wholeRows();

    await useLandingDraftStore.persist.rehydrate();

    expect(wholeRows().map((row) => row.id)).toEqual([first.id]);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(wholeRows()[0]?.wholeDraftAnnotations).toEqual([canvas]);
    expect(composerAnnotations() ?? []).toEqual([]);
  });

  it("lets a second tab receive the returned draft by a storage event, once, and never into a free composer", async () => {
    const canvas = await canvasRecord("canvas-eight");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [sent] = wholeRows();
    const prefix = recordMapStoragePrefix(persistKey("whole-landing-drafts"));
    let sentKey: string | null = null;
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) sentKey = key;
    }
    if (sentKey === null) throw new Error("The returned draft was not stored");
    const stored = localStorage.getItem(sentKey);
    if (stored === null) throw new Error("The returned draft was not stored");

    // The other tab's row, as it reaches this tab: same record, its own id.
    const received = uuidv4();
    const receivedKey = recordMapStorageKey(
      persistKey("whole-landing-drafts"),
      received,
    );
    const receivedValue = JSON.stringify({
      ...JSON.parse(stored),
      id: received,
    });
    localStorage.setItem(receivedKey, receivedValue);
    const deliver = () =>
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: receivedKey,
          newValue: receivedValue,
          storageArea: localStorage,
        }),
      );
    deliver();
    deliver();

    const ids = wholeRows().map((row) => row.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids)).toEqual(new Set([sent.id, received]));
    const arrived = wholeRows().find((row) => row.id === received);
    expect(arrived?.wholeDraftAnnotations).toEqual([canvas]);
    expect(arrived?.closed).toBe(true);
    expect(composerAnnotations() ?? []).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
    ).toEqual(EMPTY_DOC);

    localStorage.removeItem(receivedKey);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: receivedKey,
        newValue: null,
        storageArea: localStorage,
      }),
    );
    expect(wholeRows().map((row) => row.id)).toEqual([sent.id]);
  });

  it("keeps a draft open in this tab when another tab that closed it there saves it", async () => {
    const canvas = await canvasRecord(uuidv4());
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [returned] = wholeRows();
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((row) =>
        row.id === returned.id ? { ...row, closed: false } : row,
      ),
    }));
    const key = recordMapStorageKey(
      persistKey("whole-landing-drafts"),
      returned.id,
    );
    const stored = localStorage.getItem(key);
    if (stored === null) throw new Error("Missing recovery");
    const sent = JSON.stringify({
      ...JSON.parse(stored),
      content: OCCUPIED_DOC,
      closedOnThisDevice: true,
    });
    localStorage.setItem(key, sent);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue: sent,
        storageArea: localStorage,
      }),
    );

    const [received] = wholeRows();
    expect(received.content).toEqual(OCCUPIED_DOC);
    expect(landingDraftOpenHere(received)).toBe(true);
  });

  async function reloadedTabBeforeRemoval() {
    const canvas = await canvasRecord(uuidv4());
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [original] = wholeRows();
    const key = recordMapStorageKey(
      persistKey("whole-landing-drafts"),
      original.id,
    );
    const first = localStorage.getItem(key);
    if (first === null) throw new Error("Missing recovery");
    useLandingDraftStore
      .getState()
      .removeWholeDraftAnnotation(original.id, canvas.annotationId);
    const newer = localStorage.getItem(key);
    if (newer === null) throw new Error("Missing edited recovery");

    localStorage.setItem(key, first);
    await useLandingDraftStore.persist.rehydrate();
    expect(wholeRows()[0].wholeDraftAnnotations).toEqual([canvas]);
    localStorage.setItem(key, newer);
    const deliver = () =>
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          newValue: newer,
          storageArea: localStorage,
        }),
      );
    return { key, newer, deliver, canvas, original };
  }

  it("does not put a removed card back when a reloaded tab saves before receiving the other tab's edit", async () => {
    const { key, newer, deliver } = await reloadedTabBeforeRemoval();
    installOrdinaryDraft();
    expect(localStorage.getItem(key)).toBe(newer);
    deliver();
    expect(wholeRows()[0].wholeDraftAnnotations).toEqual([]);
  });

  it.each(["busy editor", "caret move", "image paste"])(
    "keeps the other tab's removal after the editor settles (%s)",
    async (work) => {
      const { key, newer, deliver, canvas, original } =
        await reloadedTabBeforeRemoval();
      const runtime = draftRuntimeRegistry.getOrHydrate(original.id);
      if (runtime === null) throw new Error("Missing editor");
      const pastedHash = work === "image paste" ? await storedImage(82) : null;
      const end = runtime.beginWork();
      try {
        deliver();
        expect(wholeRows()[0].wholeDraftAnnotations).toEqual([canvas]);
        installOrdinaryDraft();
        expect(localStorage.getItem(key)).toBe(newer);
        if (pastedHash !== null) {
          runtime.setSnapshot(
            {
              type: "doc",
              content: [
                ...(original.content.content ?? []),
                {
                  type: "imageAttachment",
                  attrs: {
                    id: uuidv4(),
                    hash: pastedHash,
                    byHashEligible: true,
                    mimeType: "image/png",
                  },
                },
              ],
            },
            null,
          );
        } else if (work === "caret move") {
          runtime.setSelection({ from: 1, to: 1 });
        }
        runtime.flush();
      } finally {
        end();
      }
      await vi.waitFor(() =>
        expect(wholeRows()[0].wholeDraftAnnotations).toEqual([]),
      );
      const expectedHashes = pastedHash === null ? [] : [pastedHash];
      expect(landingDraftImageHashes(wholeRows()[0])).toEqual(expectedHashes);
      await useLandingDraftStore.persist.rehydrate();
      expect(wholeRows()[0].wholeDraftAnnotations).toEqual([]);
      expect(landingDraftImageHashes(wholeRows()[0])).toEqual(expectedHashes);
    },
  );

  it("keeps the other tab's removal when this tab picks a model while its editor is busy", async () => {
    const { key, deliver, canvas, original } = await reloadedTabBeforeRemoval();
    const runtime = draftRuntimeRegistry.getOrHydrate(original.id);
    if (runtime === null) throw new Error("Missing editor");
    const picked = { ...PICKED_SETTINGS, model: "gpt-6.1-luna" };
    const stored = (): unknown => {
      const value = localStorage.getItem(key);
      if (value === null) throw new Error("Missing recovery");
      return JSON.parse(value);
    };
    const end = runtime.beginWork();
    try {
      deliver();
      expect(wholeRows()[0].wholeDraftAnnotations).toEqual([canvas]);
      useLandingDraftStore.getState().setDraftSettings(original.id, picked);
      expect(stored()).toMatchObject({
        wholeDraftAnnotations: [],
        settings: { model: picked.model },
      });
    } finally {
      end();
    }
    await vi.waitFor(() =>
      expect(wholeRows()[0].wholeDraftAnnotations).toEqual([]),
    );
    expect(wholeRows()[0].settings?.model).toBe(picked.model);
    await useLandingDraftStore.persist.rehydrate();
    expect(wholeRows()[0]).toMatchObject({
      wholeDraftAnnotations: [],
      settings: { model: picked.model },
    });
  });

  it("keeps the message pending when its whole draft cannot be saved, and saves it whole once storage has room", async () => {
    const canvas = await canvasRecord(uuidv4());
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    const wholePrefix = recordMapStoragePrefix(
      persistKey("whole-landing-drafts"),
    );
    const write = localStorage.setItem.bind(localStorage);
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((name, value) => {
        if (name.startsWith(wholePrefix))
          throw new DOMException("No room", "QuotaExceededError");
        write(name, value);
      });
    try {
      const refused = await returnPendingSandboxMessage(
        SEND_ID,
        false,
        true,
      ).catch(() => null);
      expect(refused?.kind).not.toBe("landing-draft");
    } finally {
      refuse.mockRestore();
      release();
    }

    await useLandingDraftStore.persist.rehydrate();
    await usePendingSandboxSendStore.persist.rehydrate();
    expect(wholeRows()).toEqual([]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
    ).toBeDefined();

    const replay = holdPendingSandboxSendOwnership(SEND_ID);
    expect(await replay.ready).toBe(true);
    try {
      expect(await resumePendingSandboxMessageReturn(SEND_ID)).toEqual({
        kind: "landing-draft",
        draftId: pendingSandboxRecoveryDraftId(SEND_ID),
      });
    } finally {
      replay.release();
    }
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(wholeRows()[0]?.wholeDraftAnnotations).toEqual([canvas]);
    // Kept out of the shared list an app that has not updated reads.
    expect(localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) ?? "").not.toContain(
      pendingSandboxRecoveryDraftId(SEND_ID),
    );
  });

  it("lets an opened whole draft pass the save a staged Send or Open terminal makes, and still refuses one storage drops", async () => {
    const canvas = await canvasRecord(uuidv4());
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });
    await returnPendingSandboxMessage(SEND_ID, false, true);
    release();
    const [returned] = wholeRows();
    useLandingDraftStore.getState().openDraft(returned.id);
    useLandingDraftStore
      .getState()
      .setDraftSelection(returned.id, { from: 1, to: 1 });
    expect(wholeRows()[0].closed).toBe(false);
    // What the staged gestures run before they start the sandbox.
    const pressSaves = () =>
      withLandingDraftWrite(returned.id, () =>
        saveSandboxDraft(
          useLandingDraftStore.getState(),
          useLandingDraftStore.persist,
          { landingDraftId: returned.id },
          "press",
        ),
      );

    expect(pressSaves()).toBe(true);

    const wholePrefix = recordMapStoragePrefix(
      persistKey("whole-landing-drafts"),
    );
    const write = localStorage.setItem.bind(localStorage);
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((name, value) => {
        if (name.startsWith(wholePrefix))
          throw new DOMException("No room", "QuotaExceededError");
        write(name, value);
      });
    try {
      expect(pressSaves()).toBe(false);
    } finally {
      refuse.mockRestore();
    }
  });

  it("leaves an ordinary draft as it was, never converting it", async () => {
    installOrdinaryDraft();
    const before = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === ORDINARY_DRAFT_ID);
    const canvas = await canvasRecord("canvas-four");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });

    await returnPendingSandboxMessage(SEND_ID, false, true);

    const ordinary = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === ORDINARY_DRAFT_ID);
    expect(ordinary).toBe(before);
    expect(ordinary?.wholeDraftAnnotations).toBeUndefined();
    expect(wholeRows().map((row) => row.id)).toEqual([
      pendingSandboxRecoveryDraftId(SEND_ID),
    ]);
    release();
  });
});

describe("the places a message keeps", () => {
  it.each([
    ["a plain message", [] as readonly BrowserAnnotationRecord[]],
    ["a browser-page-only capture", "page" as const],
  ])("%s returns to its chat composer on the web", async (_name, kind) => {
    const records = kind === "page" ? [await pageRecord("page-five")] : [];
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: records,
    });

    const returned = await returnPendingSandboxMessage(SEND_ID, false, true);

    expect(returned).toMatchObject({ kind: "chat", chatId: CHAT_ID });
    expect(composerAnnotations() ?? []).toEqual(records);
    expect(wholeRows()).toEqual([]);
    release();
  });
});

describe.each([
  ["the installed phone app", () => setMobileApp(true)],
  ["a desktop window", shellIsDesktopWindow],
])("a canvas-bearing message returned in %s", (_name, enter) => {
  it("goes back to its chat composer with its annotations when the composer is free", async () => {
    enter();
    const canvas = await canvasRecord("canvas-six");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });

    const returned = await returnPendingSandboxMessage(SEND_ID, false, true);

    expect(returned).toMatchObject({ kind: "chat", chatId: CHAT_ID });
    expect(composerAnnotations()).toEqual([canvas]);
    expect(wholeRows()).toEqual([]);
    release();
  });

  it("saves the whole draft when the composer is occupied, leaving the newer text in place", async () => {
    enter();
    useComposerDraftStore.getState().replaceDraft(ADDRESS, OCCUPIED_DOC, null);
    const canvas = await canvasRecord("canvas-seven");
    const release = await ownedMessageSend({
      kind: "message",
      chatId: CHAT_ID,
      browserAnnotations: [canvas],
    });

    const returned = await returnPendingSandboxMessage(SEND_ID, false, true);

    expect(returned).toEqual({
      kind: "landing-draft",
      draftId: pendingSandboxRecoveryDraftId(SEND_ID),
    });
    expect(wholeRows()[0]?.wholeDraftAnnotations).toEqual([canvas]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
    ).toEqual(OCCUPIED_DOC);
    release();
  });
});
