import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  browserAnnotationRecordSchema,
  canvasAnnotationRecordSchema,
} from "@traycer/protocol/persistence/epic/schemas";
import { setMobileApp } from "@/lib/mobile-app";
import { composerCanvasAnnotationsKey } from "@/lib/persist";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import {
  installReturnedComposerDraft,
  useComposerDraftStore,
} from "../composer-draft-store";
import { persistedCanvasAnnotationImageHashes } from "../composer-canvas-persistence";

const STORAGE_KEY = "traycer-gui-app:composer-drafts";
const CHAT_ID = "chat-1";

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

function storedEntries(): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    const value = key === null ? null : window.localStorage.getItem(key);
    if (key !== null && value !== null) entries.push([key, value]);
  }
  return entries;
}

/**
 * A fresh launch of the window: nothing in memory, then hydrate from
 * localStorage. Clearing the in-memory store writes through the persist
 * middleware, so what the previous launch left on disk is put back first.
 */
async function relaunchAs(windowId: string): Promise<void> {
  const onDisk = storedEntries();
  runAsWindow(windowId);
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  window.localStorage.clear();
  for (const [key, value] of onDisk) window.localStorage.setItem(key, value);
  await useComposerDraftStore.persist.rehydrate();
}

function annotationIds(): readonly string[] {
  return (
    useComposerDraftStore.getState().drafts[CHAT_ID]?.browserAnnotations ?? []
  ).map((record) => record.annotationId);
}

function storageEntries(
  storage: Storage,
): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    const value = key === null ? null : storage.getItem(key);
    if (key !== null && value !== null) entries.push([key, value]);
  }
  return entries;
}

/**
 * A restart of the installed app or of a web tab: no shell window identity,
 * memory emptied, then the store rehydrates from whatever storage survived.
 * `keepSession: false` is a brand-new tab, which has no session storage.
 */
async function restart(keepSession: boolean): Promise<void> {
  const local = storageEntries(window.localStorage);
  const session = keepSession ? storageEntries(window.sessionStorage) : [];
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
  for (const [key, value] of local) window.localStorage.setItem(key, value);
  for (const [key, value] of session) window.sessionStorage.setItem(key, value);
  await useComposerDraftStore.persist.rehydrate();
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "runnerHost");
  setMobileApp(false);
  window.localStorage.clear();
  window.sessionStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("canvas annotations in the shared composer drafts", () => {
  it("keep a canvas card in its own window across a reload, out of the shared drafts, and browser cards stay shared", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(CHAT_ID, TYPED, null);
    store.addBrowserAnnotation(CHAT_ID, BROWSER);
    store.addBrowserAnnotation(CHAT_ID, CANVAS);

    const shared = window.localStorage.getItem(STORAGE_KEY) ?? "";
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
    store.setSnapshot(CHAT_ID, TYPED, null);
    store.addBrowserAnnotation(CHAT_ID, BROWSER);
    store.addBrowserAnnotation(CHAT_ID, CANVAS);

    await relaunchAs("window-b");

    expect(annotationIds()).toEqual(["browser-ann"]);
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      TYPED,
    );
  });

  it("survive another window editing and persisting the same chat's draft", async () => {
    runAsWindow("window-a");
    const first = useComposerDraftStore.getState();
    first.setSnapshot(CHAT_ID, TYPED, null);
    first.addBrowserAnnotation(CHAT_ID, CANVAS);

    await relaunchAs("window-b");
    useComposerDraftStore.getState().setSnapshot(CHAT_ID, EDITED, null);
    useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(CHAT_ID, "browser-ann");

    await relaunchAs("window-a");
    expect(annotationIds()).toEqual(["canvas-ann"]);
  });

  it("keep their crop rooted for image cleanup while another window is the one running", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(CHAT_ID, TYPED, null);
    store.addBrowserAnnotation(CHAT_ID, {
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
            [CHAT_ID]: {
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

describe("canvas annotations without a native window identity", () => {
  const MOBILE_KEY = composerCanvasAnnotationsKey("mobile");
  const SESSION_KEY = composerCanvasAnnotationsKey("session");

  function persistedDraftRow(): Record<string, unknown> {
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? "{}";
    const parsed: unknown = JSON.parse(raw);
    const state =
      typeof parsed === "object" && parsed !== null && "state" in parsed
        ? parsed.state
        : null;
    const drafts =
      typeof state === "object" && state !== null && "drafts" in state
        ? state.drafts
        : null;
    const row =
      typeof drafts === "object" && drafts !== null && CHAT_ID in drafts
        ? drafts[CHAT_ID]
        : null;
    return typeof row === "object" && row !== null ? { ...row } : {};
  }

  it("the installed phone app keeps a canvas card and its crop in the composer draft across a restart", async () => {
    setMobileApp(true);
    const store = useComposerDraftStore.getState();
    store.setSnapshot(CHAT_ID, TYPED, null);
    store.addBrowserAnnotation(CHAT_ID, {
      ...CANVAS,
      imageFileName: "canvas-selection.png",
      imageHash: "crop-of-phone",
    });

    const shared = window.localStorage.getItem(STORAGE_KEY) ?? "";
    expect(shared).toContain("canvas-ann");
    expect(window.localStorage.getItem(MOBILE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();

    setMobileApp(false);
    await restart(false);
    setMobileApp(true);
    expect(annotationIds()).toEqual(["canvas-ann"]);
    expect(landingLiveImageRootHashes()).toContain("crop-of-phone");
  });

  it("a returned task draft persists its cards and receipt, and restart does not restore a card the person removed", async () => {
    setMobileApp(true);

    const initialRevision =
      useComposerDraftStore.getState().drafts[CHAT_ID]?.revision ?? 0;
    const installed = installReturnedComposerDraft(
      CHAT_ID,
      TYPED,
      { id: "send-1", records: [CANVAS, BROWSER] },
      (id) => id === "send-1",
    );
    expect(installed).toEqual({
      kind: "applied",
      revision: initialRevision + 1,
    });
    const row = persistedDraftRow();
    expect(row.returnedSendId).toBe("send-1");
    expect(JSON.stringify(row.content)).toContain("draft");
    expect(JSON.stringify(row.browserAnnotations)).toContain("canvas-ann");
    expect(JSON.stringify(row.browserAnnotations)).toContain("browser-ann");
    expect(window.localStorage.getItem(MOBILE_KEY)).toBeNull();
    expect(annotationIds()).toEqual(["canvas-ann", "browser-ann"]);

    useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(CHAT_ID, "canvas-ann");
    expect(annotationIds()).toEqual(["browser-ann"]);

    await restart(false);
    expect(annotationIds()).toEqual(["browser-ann"]);
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ID]?.returnedSendId,
    ).toBe("send-1");

    // The person typed more before the pending record was retired; the
    // replay of the same return changes nothing.
    useComposerDraftStore.getState().setSnapshot(CHAT_ID, EDITED, null);
    const editedRevision =
      useComposerDraftStore.getState().drafts[CHAT_ID]?.revision;
    const replayed = installReturnedComposerDraft(
      CHAT_ID,
      TYPED,
      { id: "send-1", records: [CANVAS, BROWSER] },
      (id) => id === "send-1",
    );
    expect(replayed).toEqual({ kind: "applied", revision: editedRevision });
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      EDITED,
    );
    expect(annotationIds()).toEqual(["browser-ann"]);
  });

  it("repairs only a refused desktop Canvas write when the return is retried", async () => {
    runAsWindow("returning-window");
    const sidecar = composerCanvasAnnotationsKey("returning-window");
    const realSetItem = Storage.prototype.setItem.bind(window.localStorage);
    const refused = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === sidecar) throw new Error("storage unavailable");
        realSetItem(key, value);
      });
    try {
      expect(
        installReturnedComposerDraft(
          CHAT_ID,
          TYPED,
          { id: "send-1", records: [CANVAS] },
          () => true,
        ),
      ).toEqual({ kind: "storage-failed" });
      expect(persistedDraftRow().returnedSendId).toBe("send-1");
      expect(window.localStorage.getItem(sidecar)).toBeNull();
    } finally {
      refused.mockRestore();
    }
    await relaunchAs("returning-window");
    useComposerDraftStore.getState().setSnapshot(CHAT_ID, EDITED, null);
    const sharedBeforeRetry = window.localStorage.getItem(STORAGE_KEY);
    const revision = useComposerDraftStore.getState().drafts[CHAT_ID]?.revision;
    expect(
      installReturnedComposerDraft(
        CHAT_ID,
        TYPED,
        { id: "send-1", records: [CANVAS] },
        () => true,
      ),
    ).toEqual({ kind: "applied", revision });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(sharedBeforeRetry);
    expect(annotationIds()).toEqual(["canvas-ann"]);
    await relaunchAs("returning-window");
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      EDITED,
    );
    expect(annotationIds()).toEqual(["canvas-ann"]);
  });

  it("an ordinary web tab keeps its card in session storage only, so a new tab does not see it", async () => {
    const store = useComposerDraftStore.getState();
    store.setSnapshot(CHAT_ID, TYPED, null);
    store.addBrowserAnnotation(CHAT_ID, CANVAS);

    expect(window.sessionStorage.getItem(SESSION_KEY)).toContain("canvas-ann");
    expect(window.localStorage.getItem(MOBILE_KEY)).toBeNull();
    expect(JSON.stringify(storageEntries(window.localStorage))).not.toContain(
      "canvas note",
    );

    await restart(true);
    expect(annotationIds()).toEqual(["canvas-ann"]);

    await restart(false);
    expect(annotationIds()).toEqual([]);
  });
});
