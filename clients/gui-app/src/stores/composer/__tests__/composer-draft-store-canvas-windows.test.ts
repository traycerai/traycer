import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  browserAnnotationRecordSchema,
  canvasAnnotationRecordSchema,
} from "@traycer/protocol/persistence/epic/schemas";
import { useComposerDraftStore } from "../composer-draft-store";
import { persistedCanvasAnnotationImageHashes } from "../composer-canvas-persistence";
import { setMobileApp } from "@/lib/mobile-app";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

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
    useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
      ?.browserAnnotations ?? []
  ).map((record) => record.annotationId);
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  setMobileApp(false);
  window.sessionStorage.clear();
  Reflect.deleteProperty(globalThis, "runnerHost");
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("canvas annotations in the shared composer drafts", () => {
  it("keep a canvas card in its own window across a reload, out of the shared drafts, and browser cards stay shared", async () => {
    runAsWindow("window-a");
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, BROWSER);
    store.addBrowserAnnotation(ADDRESS, CANVAS);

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

describe("canvas annotations on the installed phone app", () => {
  /** A process restart: memory and session storage are gone, local storage is kept. */
  async function restartPhone(): Promise<void> {
    const onDisk = storedEntries();
    window.sessionStorage.clear();
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    window.localStorage.clear();
    for (const [key, value] of onDisk) window.localStorage.setItem(key, value);
    await useComposerDraftStore.persist.rehydrate();
  }

  it("survive a restart that drops session storage, and stay out of the shared drafts", async () => {
    setMobileApp(true);
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, BROWSER);
    store.addBrowserAnnotation(ADDRESS, CANVAS);
    expect(window.localStorage.getItem(STORAGE_KEY) ?? "").not.toContain(
      "canvas-ann",
    );

    await restartPhone();

    expect(annotationIds()).toEqual(
      expect.arrayContaining(["browser-ann", "canvas-ann"]),
    );
    expect(annotationIds()).toHaveLength(2);
  });

  it("move a canvas card a web session left in session storage into the phone's durable record", async () => {
    setMobileApp(false);
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, TYPED, null);
    store.addBrowserAnnotation(ADDRESS, CANVAS);
    expect(window.sessionStorage.length).toBeGreaterThan(0);

    const session: Array<readonly [string, string]> = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      const value = key === null ? null : window.sessionStorage.getItem(key);
      if (key !== null && value !== null) session.push([key, value]);
    }
    const onDisk = storedEntries();
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    window.localStorage.clear();
    for (const [key, value] of onDisk) window.localStorage.setItem(key, value);
    for (const [key, value] of session)
      window.sessionStorage.setItem(key, value);
    setMobileApp(true);
    await useComposerDraftStore.persist.rehydrate();
    expect(annotationIds()).toEqual(["canvas-ann"]);

    useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(ADDRESS, "canvas-ann");
    await restartPhone();
    expect(annotationIds()).toEqual([]);
  });
});
