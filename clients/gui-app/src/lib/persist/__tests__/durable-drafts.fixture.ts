import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";
import type { BotThreadBoxDraft } from "@/stores/bots/bot-drafts-store";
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

const BOT = "bot-1";

const ANCHOR = "anchor-1";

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
  readonly bots: typeof import("@/stores/bots/bot-drafts-store");
  readonly storage: typeof import("@/lib/bots/bot-box-draft-storage");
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

/** {@link openDraftWindow}, its draft images in `images` where not `null`. */
async function openDraftWindowWithImages(
  main: DesktopStateTestMain,
  windowId: string,
  images: RealDraftImagesMain | null,
): Promise<DraftWindow> {
  await launchDesktopDraftWindow(main, windowId, images);
  return {
    composer: await import("@/stores/composer/composer-draft-store"),
    bots: await import("@/stores/bots/bot-drafts-store"),
    storage: await import("@/lib/bots/bot-box-draft-storage"),
    budget: await import("@/lib/composer/landing-image-budget"),
    interviews: await import("@/stores/composer/interview-draft-store"),
    newConversations:
      await import("@/stores/epics/new-conversation-modal-store"),
  };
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
  const draftWindow: DraftWindow = {
    composer: await import("@/stores/composer/composer-draft-store"),
    bots: await import("@/stores/bots/bot-drafts-store"),
    storage: await import("@/lib/bots/bot-box-draft-storage"),
    budget: await import("@/lib/composer/landing-image-budget"),
    interviews: await import("@/stores/composer/interview-draft-store"),
    newConversations:
      await import("@/stores/epics/new-conversation-modal-store"),
  };
  return {
    window: draftWindow,
    bridge: late.bridge,
    attach: () => late.attach(COMPOSER_KEY),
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
      hostId: "host-1",
      editorRef: editor.editorRef,
      editorReadyTick: 0,
      chatTitle: null,
      epicTitle: null,
    }),
  );
  return { editor, view, EMPTY_COMPOSER_DOC };
}

/** An account's bot drafts as a build that kept them in Local Storage wrote them. */
function writeOlderBuildBotDrafts(
  accountId: string,
  boxes: Readonly<Record<string, string>>,
): void {
  window.localStorage.setItem(
    `traycer-gui-app:bot-box-drafts:${accountId}`,
    JSON.stringify({
      state: {
        threadBoxes: {
          [BOT]: Object.fromEntries(
            Object.entries(boxes).map(([key, text]) => [
              key,
              { text, content: null, seedId: 0, replyTo: null },
            ]),
          ),
        },
      },
      version: 1,
    }),
  );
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

/** The bot store's thread boxes, by bot and then by box key. */
type StoredThreadBoxes = Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, BotThreadBoxDraft>>>>>
>;

async function readAccountBoxes(
  draftWindow: DraftWindow,
  accountId: string,
): Promise<StoredThreadBoxes> {
  const { useBotDraftsStore } = draftWindow.bots;
  const { botBoxDraftsKey } = await import("@/lib/persist");
  useBotDraftsStore.persist.setOptions({ name: botBoxDraftsKey(accountId) });
  await useBotDraftsStore.persist.rehydrate();
  return useBotDraftsStore.getState().threadBoxes;
}

const mountedBotBridges = new WeakSet<DraftWindow>();

/**
 * Makes `accountId` the signed-in account of the window through the real bot
 * drafts lifecycle bridge, and waits until that account's drafts are read.
 */
async function switchBotDraftAccount(
  draftWindow: DraftWindow,
  accountId: string,
): Promise<StoredThreadBoxes> {
  const { createElement } = await import("react");
  const { act, render } = await import("@testing-library/react");
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query");
  const { BotDraftsPersistLifecycleBridge } =
    await import("@/providers/bot-drafts-persist-lifecycle-bridge");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const { botBoxDraftsKey } = await import("@/lib/persist");
  if (!mountedBotBridges.has(draftWindow)) {
    mountedBotBridges.add(draftWindow);
    const { unmount } = render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(BotDraftsPersistLifecycleBridge, { children: null }),
      ),
    );
    onTestFinished(unmount);
  }
  const { useBotDraftsStore } = draftWindow.bots;
  const name = botBoxDraftsKey(accountId);
  const read = Promise.withResolvers<void>();
  const stop = useBotDraftsStore.persist.onFinishHydration(() => {
    if (useBotDraftsStore.persist.getOptions().name === name) read.resolve();
  });
  act(() =>
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: accountId, userName: accountId, email: accountId },
    }),
  );
  await read.promise;
  stop();
  return useBotDraftsStore.getState().threadBoxes;
}

async function typeInBox(
  draftWindow: DraftWindow,
  text: string,
): Promise<void> {
  await typeInBoxAt(draftWindow, ANCHOR, text);
}

async function typeInBoxAt(
  draftWindow: DraftWindow,
  key: string,
  text: string,
): Promise<void> {
  draftWindow.bots.useBotDraftsStore
    .getState()
    .typeThreadBox(BOT, key, { text, content: null, held: [] });
  await vi.advanceTimersByTimeAsync(
    draftWindow.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
  );
}

/**
 * The Local Storage keys a draft is kept under, routed or retired. Other
 * stores write their own keys as the window loads.
 */
function draftKeysInLocalStorage(): string[] {
  return Object.keys(window.localStorage).filter((key) =>
    /^traycer-gui-app:(composer-draft|composer-canvas-annotations|bot-box-drafts|interview-drafts|new-conversation-drafts)/u.test(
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

/**
 * Where the typing window's write is when the late notice comes: still
 * waiting on its timer, or sent and refused by main before or after it.
 */
type StaleBoxTimer =
  | "waiting"
  | "refused-before-notice"
  | "refused-after-notice";

/**
 * A window types into a bot box, its write still waiting, while main
 * accepts a clear whose notice to that window is late, and another
 * window's box written after the clear reaches it first.
 */
async function typedBeforeALateClear(
  readNewerBeforeNotice: boolean,
  timer: StaleBoxTimer,
) {
  const main = await launchMain();
  const late = await openDraftWindowLateAttach(
    main,
    "late-clear-writer",
    (bridge) => {
      bridge.holdCleared = true;
      // Exercise writes while every notice carrying the new revision is delayed.
      bridge.onAdmission = () => ({ dispose: () => undefined });
    },
  );
  await late.attach();
  const writer = late.window;
  await readAccountBoxes(writer, ACCOUNT_A);
  writer.bots.useBotDraftsStore.getState().typeThreadBox(BOT, ANCHOR, {
    text: "before Clear",
    content: null,
    held: [],
  });
  const { revision } = await main.service.clear({
    requestId: "clear-notice-late",
  });
  await main.service.setItem({
    requestId: "sibling-box-after-the-clear",
    id: { key: BOT_BOX_DRAFTS_ROUTE_KEY, accountId: null },
    clearRevision: revision,
    edit: {
      version: 1,
      fields: [],
      operation: {
        kind: "bot-box-write",
        account: ACCOUNT_A,
        forgetBots: [],
        boxes: [
          {
            botId: BOT,
            key: "after",
            next: JSON.stringify({
              text: "after Clear",
              content: null,
              seedId: 0,
              replyTo: null,
            }),
            when: { kind: "always" },
          },
        ],
      },
    },
  });
  if (readNewerBeforeNotice) {
    const boxes = await readAccountBoxes(writer, ACCOUNT_A);
    expect(boxes[BOT]?.after?.text).toBe("after Clear");
  }
  if (timer === "waiting") {
    late.bridge.releaseCleared();
    return { main, writer };
  }
  const setItem = vi.spyOn(late.bridge, "setItem");
  late.bridge.holdReplies = timer === "refused-after-notice";
  await vi.advanceTimersByTimeAsync(
    writer.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
  );
  expect(setItem).toHaveBeenCalledTimes(1);
  const refusal: unknown = setItem.mock.results[0]?.value;
  if (timer === "refused-before-notice") {
    await expect(refusal).resolves.toMatchObject({ outcome: "refused" });
    late.bridge.releaseCleared();
  } else {
    late.bridge.releaseCleared();
    late.bridge.holdReplies = false;
    late.bridge.releaseReplies();
    await expect(refusal).resolves.toMatchObject({ outcome: "refused" });
  }
  return { main, writer };
}

export {
  COMPOSER_KEY,
  ACCOUNT_A,
  ACCOUNT_B,
  BOT,
  ANCHOR,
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
  readAccountBoxes,
  switchBotDraftAccount,
  typeInBox,
  draftKeysInLocalStorage,
  openLegacyComposerWindow,
  composerText,
  ANSWER,
  mains,
  writeOlderBuildBotDrafts,
  openWindowFile,
  renderLateComposer,
  typeInBoxAt,
  typeThroughClearBeforeAttach,
  BEFORE_CLEAR,
  type DraftWindow,
  openDraftWindowWithImages,
  typedBeforeALateClear,
};
