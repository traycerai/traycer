import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";
import {
  DesktopStateTestAuthSession,
  type DesktopStateTestBridge,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { type RealDraftImagesMain } from "@/lib/composer/__tests__/real-draft-images-main";
import {
  launchDesktopDraftWindow,
  launchDesktopDraftWindowAttachingLate,
  openSavedLandingWindows,
} from "./desktop-draft-window";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

const ACCOUNT_A = "account-a";

const ACCOUNT_B = "account-b";

const ADDRESS = { epicId: "epic-1", chatId: "chat-1" };

const OTHER_ADDRESS = { epicId: "epic-1", chatId: "chat-2" };

const IMAGE_HASH = "a".repeat(64);

const OTHER_IMAGE_HASH = "b".repeat(64);

const WINDOW_IMAGE_HASH = "c".repeat(64);

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/**
 * A document nested deeper than the main process lets a record nest (64): a
 * draft is kept whatever its shape.
 */
function deepDoc(text: string): JsonContent {
  let node: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text }],
  };
  for (let level = 0; level < 40; level += 1) {
    node = {
      type: "bulletList",
      content: [{ type: "listItem", content: [node] }],
    };
  }
  return { type: "doc", content: [node] };
}

function imageDoc(hash: string, partition: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "see" },
          { type: "imageAttachment", attrs: { hash, partition } },
        ],
      },
    ],
  };
}

function canvasAnnotation(annotationId: string, imageHash: string | null) {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1,
    comment: annotationId,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: imageHash === null ? null : `${annotationId}.png`,
    imageHash,
  });
}

/** What a launch of one desktop window loads, as the desktop entry loads it. */
interface DraftWindow {
  readonly composer: typeof import("@/stores/composer/composer-draft-store");
  readonly budget: typeof import("@/lib/composer/landing-image-budget");
  readonly interviews: typeof import("@/stores/composer/interview-draft-store");
  readonly newConversations: typeof import("@/stores/epics/new-conversation-modal-store");
}

const temporaryDirectories = { preferences: "", windows: "" };

const mains: DesktopStateTestMain[] = [];

/** A main process over the folder the previous one left: the next launch. */
async function launchMain(): Promise<DesktopStateTestMain> {
  const main =
    temporaryDirectories.preferences === ""
      ? await DesktopStateTestMain.create()
      : await DesktopStateTestMain.createIn(
          temporaryDirectories.preferences,
          new DesktopStateTestAuthSession(),
          nodeDesktopStateFs,
        );
  temporaryDirectories.preferences = main.directory;
  mains.push(main);
  return main;
}

/**
 * One window's launch, through the desktop entry: fold the Local Storage
 * drafts, open the preferences, retire the folded sources, then load the
 * stores. Each call is a fresh module graph, so two calls are two windows.
 */
async function openDraftWindow(
  main: DesktopStateTestMain,
  windowId: string,
): Promise<DraftWindow> {
  return openDraftWindowWithImages(main, windowId, null);
}

async function signInDefaultDraftAccount(): Promise<void> {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: ACCOUNT_A, username: ACCOUNT_A },
    profile: {
      userId: ACCOUNT_A,
      userName: ACCOUNT_A,
      email: "a@example.test",
    },
  });
}

/** {@link openDraftWindow}, its draft images in `images` where not `null`. */
async function openDraftWindowWithImages(
  main: DesktopStateTestMain,
  windowId: string,
  images: RealDraftImagesMain | null,
): Promise<DraftWindow> {
  await launchDesktopDraftWindow(main, windowId, images);
  await signInDefaultDraftAccount();
  const draftWindow: DraftWindow = {
    composer: await import("@/stores/composer/composer-draft-store"),
    budget: await import("@/lib/composer/landing-image-budget"),
    interviews: await import("@/stores/composer/interview-draft-store"),
    newConversations:
      await import("@/stores/epics/new-conversation-modal-store"),
  };
  await main.flush();
  await Promise.resolve();
  await Promise.resolve();
  await main.flush();
  await Promise.resolve();
  await Promise.resolve();
  return draftWindow;
}

/**
 * A window whose opens of the preferences fail until `attach`: its stores
 * load before the draft records are known, and the retry after it attaches
 * them. `prepare` sets up its bridge before its first open.
 */
async function openDraftWindowLateAttach(
  main: DesktopStateTestMain,
  windowId: string,
  prepare: (bridge: DesktopStateTestBridge) => void,
): Promise<{
  window: DraftWindow;
  bridge: DesktopStateTestBridge;
  attach: () => Promise<void>;
}> {
  const late = await launchDesktopDraftWindowAttachingLate(
    main,
    windowId,
    prepare,
  );
  await signInDefaultDraftAccount();
  const draftWindow: DraftWindow = {
    composer: await import("@/stores/composer/composer-draft-store"),
    budget: await import("@/lib/composer/landing-image-budget"),
    interviews: await import("@/stores/composer/interview-draft-store"),
    newConversations:
      await import("@/stores/epics/new-conversation-modal-store"),
  };
  return {
    window: draftWindow,
    bridge: late.bridge,
    attach: async () => {
      await late.attach(COMPOSER_KEY);
      await main.flush();
    },
  };
}

/**
 * A composer open in a late-attaching window, showing what was typed before
 * its preferences' first open answered.
 */
async function renderLateComposer(late: { window: DraftWindow }) {
  const { useChatComposerDraft } =
    await import("@/components/chat/composer/use-chat-composer-draft");
  const { createFakeComposerPromptEditorHandle, EMPTY_COMPOSER_DOC } =
    await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
  late.window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(ADDRESS, doc("typed before the open answered"), null);
  const editor = createFakeComposerPromptEditorHandle({
    ready: true,
    content: doc("typed before the open answered"),
    selection: null,
    isEmpty: false,
    onFocus: null,
    onClear: null,
  });
  const view = renderHook(() =>
    useChatComposerDraft({
      address: ADDRESS,
      followsStoredDraft: true,
      hostId: "host-1",
      editorRef: editor.editorRef,
      editorReadyTick: 0,
      chatTitle: null,
      epicTitle: null,
    }),
  );
  return { editor, view, EMPTY_COMPOSER_DOC };
}

/** A paste whose bytes are still being stored: its node carries them inline. */
function pendingImageDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: "pending-node-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 12,
              byHashEligible: true,
              b64content: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            },
          },
        ],
      },
    ],
  };
}

const BEFORE_CLEAR: DesktopPerWindowLandingDraft = {
  id: "before-clear",
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "before" }] },
    ],
  },
  selection: null,
  lastTouchedAt: 1,
  settings: null,
  workspace: null,
  closed: false,
};

/** The window file, in its own folder as in production. */

/** {@link openSavedLandingWindows} in this test's windows folder. */
async function openWindowFile(main: DesktopStateTestMain) {
  if (temporaryDirectories.windows === "")
    temporaryDirectories.windows = await mkdtemp(
      join(tmpdir(), "traycer-windows-"),
    );
  return openSavedLandingWindows(main, temporaryDirectories.windows);
}

/** Quit, lose every Local Storage key, and launch again. */
async function relaunchAfterChromiumLoss(
  main: DesktopStateTestMain,
  windowId: string,
): Promise<{ main: DesktopStateTestMain; window: DraftWindow }> {
  await main.quit();
  window.localStorage.clear();
  const next = await launchMain();
  return { main: next, window: await openDraftWindow(next, windowId) };
}

/**
 * The Local Storage keys a draft is kept under, routed or retired. Other
 * stores write their own keys as the window loads.
 */
function draftKeysInLocalStorage(): string[] {
  return Object.keys(window.localStorage).filter((key) =>
    /^traycer-gui-app:(composer-draft|composer-canvas-annotations|interview-drafts|new-conversation-drafts)/u.test(
      key,
    ),
  );
}

/** Import an earlier browser's fixture before opening the upgraded window. */
async function openLegacyComposerWindow(
  main: DesktopStateTestMain,
  windowId: string,
  seed: Readonly<Record<string, string>>,
): Promise<DraftWindow> {
  const { importLegacyLocalStorage } =
    await import("@/lib/persist/desktop-draft-import");
  // After a test restarts a renderer, older asynchronous work still has
  // access to Vitest's shared window. Give this legacy fixture its own storage.
  const legacyWindow = new JSDOM("", { url: window.location.href }).window;
  try {
    for (const [key, value] of Object.entries(seed)) {
      legacyWindow.localStorage.setItem(key, value);
    }
    await importLegacyLocalStorage(main.bridge, legacyWindow.localStorage);
    expect(legacyWindow.localStorage.length).toBe(0);
  } finally {
    legacyWindow.close();
  }
  const draftWindow = await openDraftWindow(main, windowId);
  const { whenDraftRecordServed } =
    await import("@/lib/persist/desktop-drafts");
  await whenDraftRecordServed(COMPOSER_KEY);
  return draftWindow;
}

function composerText(
  draftWindow: DraftWindow,
  address: typeof ADDRESS,
): unknown {
  const row = draftWindow.composer.selectComposerDraft(
    draftWindow.composer.useComposerDraftStore.getState().drafts,
    address,
  );
  return row?.content;
}

beforeEach(() => {
  temporaryDirectories.preferences = "";
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  for (const main of mains.splice(0)) await main.quit();
  if (temporaryDirectories.preferences !== "")
    await rm(temporaryDirectories.preferences, {
      recursive: true,
      force: true,
    });
  if (temporaryDirectories.windows !== "")
    await rm(temporaryDirectories.windows, { recursive: true, force: true });
  temporaryDirectories.windows = "";
});

const ANSWER = {
  questionIdentity: "q-1",
  selected: ["Yes"],
  selectedOptionIndices: [0],
  otherText: "typed answer",
  otherSelected: true,
};

/**
 * A window whose first open is refused types, then a clear is accepted
 * before its retry attaches. `deliver` brings the clear's notice either
 * before the retry or after it.
 */
async function typeThroughClearBeforeAttach(
  deliver: "notice first" | "snapshot first",
): Promise<void> {
  const main = await launchMain();
  const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
    bridge.holdCleared = deliver === "snapshot first";
  });
  const preferences = await import("@/lib/persist/preference-storage");
  const applied: (number | null)[] = [];
  preferences.subscribeAppliedClear(() =>
    applied.push(preferences.appliedClearRevision()),
  );
  const drafts = late.window.composer.useComposerDraftStore;
  drafts.getState().setSnapshot(ADDRESS, doc("before the clear"), null);

  const { revision } = await main.service.clear({ requestId: "clear" });
  await late.attach();
  expect(composerText(late.window, ADDRESS)).toBeUndefined();
  drafts.getState().setSnapshot(OTHER_ADDRESS, doc("after the attach"), null);
  late.bridge.releaseCleared();
  expect(composerText(late.window, OTHER_ADDRESS)).toEqual(
    doc("after the attach"),
  );
  expect(applied).toEqual([revision]);
  await main.flush();

  const next = await relaunchAfterChromiumLoss(main, "w1");
  expect(composerText(next.window, ADDRESS)).toBeUndefined();
  expect(composerText(next.window, OTHER_ADDRESS)).toEqual(
    doc("after the attach"),
  );
}

export {
  COMPOSER_KEY,
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  OTHER_ADDRESS,
  IMAGE_HASH,
  OTHER_IMAGE_HASH,
  WINDOW_IMAGE_HASH,
  doc,
  deepDoc,
  imageDoc,
  canvasAnnotation,
  temporaryDirectories,
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
  pendingImageDoc,
  relaunchAfterChromiumLoss,
  draftKeysInLocalStorage,
  openLegacyComposerWindow,
  composerText,
  ANSWER,
  mains,
  openWindowFile,
  renderLateComposer,
  typeThroughClearBeforeAttach,
  BEFORE_CLEAR,
  type DraftWindow,
  openDraftWindowWithImages,
};
