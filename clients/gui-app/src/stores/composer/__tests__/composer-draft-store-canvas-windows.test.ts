import {
  phoneCanvasAnnotationKeys,
  boundCanvasKey,
} from "@/lib/persist/phone-draft-lifetime";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  browserAnnotationRecordSchema,
  canvasAnnotationRecordSchema,
} from "@traycer/protocol/persistence/epic/schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "../composer-draft-store";
import { persistedCanvasAnnotationImageHashes } from "../composer-canvas-persistence";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";

const STORAGE_KEY = "traycer-gui-app:composer-drafts-by-task";
const CHAT_ID = "chat-1";
const ADDRESS = { epicId: "epic-1", chatId: CHAT_ID };

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "draft" }] }],
};
const EDITED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "edited" }] }],
};

const CANVAS = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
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

const BROWSER = browserAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "browser-ann",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.com",
  pageUrl: "https://example.com/",
  pageTitle: "Example",
  capturedAt: 1,
  comment: "browser note",
  counts: { elements: 0, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "browser-annotation-browser-ann.png",
  imageHash: "hash-browser",
});

/** The native shell hands each window its own id; every window shares one localStorage. */
function runAsWindow(windowId: string): void {
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
}

function signIn(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: "user-canvas-windows",
      username: "user-canvas-windows",
    },
  });
}

// Drain the old window and reset memory without issuing a draft deletion.
// The owner transition rehydrates the new window from the same disk.
async function relaunchAs(windowId: string): Promise<void> {
  await withAccountStorageLock(() => undefined);
  useAuthStore.getState().setSignedOut();
  runAsWindow(windowId);
  signIn();
  await withAccountStorageLock(() => undefined);
}

function annotationIds(): readonly string[] {
  return (
    useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
      ?.browserAnnotations ?? []
  ).map((record) => record.annotationId);
}

beforeEach(() => installFakeWebLocks().restore);

beforeEach(() => {
  window.localStorage.clear();
  signIn();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "runnerHost");
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("canvas annotations in the shared composer drafts", () => {
  it.each(["unassigned", "collision", "bound", "grant"])(
    "restores only stored phase cards in this phone session after %s refusal",
    async (mode) => {
      const owner = "user-canvas-windows";
      const { key: slot } = phoneCanvasAnnotationKeys(localStorage);
      const old = {
        ...ADDRESS,
        chatId: "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
      };
      const target = {
        ...ADDRESS,
        chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
      };
      const key = (address: typeof old) =>
        stampDraftKey(owner, chatDraftKey(address));
      const other = stampDraftKey("other-owner", chatDraftKey(old));
      const winner = { ...CANVAS, annotationId: "winner" };
      const storage = sessionStorage;
      const current = chatDraftKey(target);
      const live = () => useComposerDraftStore.getState().drafts[current];
      const locks = installFakeWebLocks();
      let allow = () => {};
      try {
        if (mode === "bound") {
          useComposerDraftStore.getState().setSnapshot(target, TYPED, null);
          await withAccountStorageLock(() => undefined);
        }
        const id = live()?.draftId;
        const address = (a: typeof old) =>
          id
            ? stampDraftKey(owner, boundCanvasKey(chatDraftKey(a), id))
            : key(a);
        const from = address(old),
          to = address(target);
        const value = id ? [CANVAS] : { unassigned: [CANVAS] };
        const before = JSON.stringify({
          [from]: value,
          [other]: value,
          ...(mode === "collision" && { [to]: { unassigned: [winner] } }),
        });
        storage.setItem(slot, before);
        if (mode === "grant") allow = locks.refuseRequests();
        const local = localStorage.setItem.bind(localStorage);
        const session = sessionStorage.setItem.bind(sessionStorage);
        const refused = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, k, v) {
            if (k === slot && mode !== "grant") throw new Error("quota");
            (this === sessionStorage ? session : local)(k, v);
          });
        await useComposerDraftStore.persist.rehydrate();
        if (mode !== "grant") await withAccountStorageLock(() => undefined);
        expect(storage.getItem(slot)).toBe(before);
        expect(live()?.browserAnnotations ?? []).toEqual(
          mode === "collision" ? [winner] : [],
        );
        expect(
          useComposerDraftStore.getState().drafts[chatDraftKey(old)],
        ).toBeUndefined();
        refused.mockRestore();
        allow();
        await useComposerDraftStore.persist.rehydrate();
        await withAccountStorageLock(() => undefined);
        expect(JSON.parse(storage.getItem(slot) ?? "{}")).toEqual({
          [other]: value,
          [to]: mode === "collision" ? { unassigned: [winner] } : value,
        });
        expect(live()?.browserAnnotations).toEqual(
          mode === "collision" ? [winner] : [CANVAS],
        );
      } finally {
        allow();
        locks.restore();
        vi.restoreAllMocks();
        storage.removeItem(slot);
      }
    },
  );

  it("keeps a phase annotation bound to its original draft after another window moves the phone row", async () => {
    const old = {
      ...ADDRESS,
      chatId: "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
    };
    const current = {
      ...ADDRESS,
      chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
    };
    const key = chatDraftKey(current);
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(old, TYPED, null);
    store.addBrowserAnnotation(old, CANVAS);
    await relaunchAs("window-b");
    expect(
      useComposerDraftStore.getState().drafts[key]?.browserAnnotations,
    ).toEqual([]);
    await relaunchAs("window-a");
    expect(
      useComposerDraftStore.getState().drafts[key]?.browserAnnotations,
    ).toEqual([CANVAS]);
  });

  it("keep a canvas card in its own window across a reload, out of the shared drafts, and browser cards stay shared", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, BROWSER);
    store.addBrowserAnnotation(ADDRESS, CANVAS);

    const browserRowKey = recordMapStorageKey(
      recordMapStorageKey(STORAGE_KEY, "user-canvas-windows"),
      JSON.stringify([
        "drafts",
        stampDraftKey("user-canvas-windows", chatDraftKey(ADDRESS)),
      ]),
    );
    await withAccountStorageLock(() => undefined);
    const shared = window.localStorage.getItem(browserRowKey) ?? "";
    expect(shared).toContain("browser-ann");
    expect(shared).not.toContain("canvas-ann");
    expect(shared).not.toContain("canvas note");

    await relaunchAs("window-a");
    expect(annotationIds()).toEqual(
      expect.arrayContaining(["browser-ann", "canvas-ann"]),
    );
    expect(annotationIds()).toHaveLength(2);
  });

  it("do not appear in another window sharing the same drafts", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, BROWSER);
    store.addBrowserAnnotation(ADDRESS, CANVAS);

    await relaunchAs("window-b");

    expect(annotationIds()).toEqual(["browser-ann"]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
    ).toEqual(TYPED);
  });

  it("survive another window editing and persisting the same chat's draft", async () => {
    runAsWindow("window-a");
    const first = useComposerDraftStore.getState();
    first.setSnapshot(ADDRESS, TYPED, null);
    first.addBrowserAnnotation(ADDRESS, CANVAS);

    await relaunchAs("window-b");
    useComposerDraftStore.getState().setSnapshot(ADDRESS, EDITED, null);
    useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(ADDRESS, "browser-ann");

    await relaunchAs("window-a");
    expect(annotationIds()).toEqual(["canvas-ann"]);
  });

  it("keep their crop rooted for image cleanup while another window is the one running", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, {
      ...CANVAS,
      annotationId: "canvas-with-crop",
      imageFileName: "canvas-selection.png",
      imageHash: "crop-of-window-a",
    });

    await relaunchAs("window-b");

    expect(annotationIds()).toEqual([]);
    expect(persistedCanvasAnnotationImageHashes()).toContain(
      "crop-of-window-a",
    );
  });

  it("are dropped when they arrive through the shared drafts, which belong to no window", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: TYPED,
              selection: null,
              browserAnnotations: [CANVAS, BROWSER],
            },
          },
        },
      }),
    );

    await relaunchAs("window-a");

    expect(annotationIds()).toEqual(["browser-ann"]);
  });
});
