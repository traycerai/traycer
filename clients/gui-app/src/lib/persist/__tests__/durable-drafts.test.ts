import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { writeLegacyStage } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS } from "@/lib/drafts/draft-capability";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  DesktopPerWindowLandingDraft,
  DesktopPerWindowSnapshot,
} from "@/lib/windows/types";
import type { BotThreadBoxDraft } from "@/stores/bots/bot-drafts-store";
import {
  LEGACY_COMPOSER_DRAFT_ID_PREFIX,
  migratedLegacyComposerDraftId,
} from "@/lib/drafts/draft-ids";
import {
  DesktopStateTestAuthSession,
  type DesktopStateTestBridge,
  DesktopStateTestMain,
  readLegacyMark,
} from "./desktop-state-test-bridge";
import {
  realDraftImagesMain,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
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

function doc(text: string) {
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

let directory = "";
const mains: DesktopStateTestMain[] = [];

/** A main process over the folder the previous one left: the next launch. */
async function launchMain(): Promise<DesktopStateTestMain> {
  const main =
    directory === ""
      ? await DesktopStateTestMain.create()
      : await DesktopStateTestMain.createIn(
          directory,
          new DesktopStateTestAuthSession(),
          nodeDesktopStateFs,
        );
  directory = main.directory;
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
let windowsDirectory = "";

/** {@link openSavedLandingWindows} in this test's windows folder. */
async function openWindowFile(main: DesktopStateTestMain) {
  if (windowsDirectory === "")
    windowsDirectory = await mkdtemp(join(tmpdir(), "traycer-windows-"));
  return openSavedLandingWindows(main, windowsDirectory);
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
  directory = "";
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  for (const main of mains.splice(0)) await main.quit();
  if (directory !== "") await rm(directory, { recursive: true, force: true });
  if (windowsDirectory !== "")
    await rm(windowsDirectory, { recursive: true, force: true });
  windowsDirectory = "";
});

describe("landing drafts saved by 1.5.x", () => {
  async function openLandingRenderer(
    main: DesktopStateTestMain,
    windowId: string,
  ) {
    const { windows } = await openWindowFile(main);
    await launchDesktopDraftWindow(main, windowId, null);
    const landing = await import("@/stores/home/landing-draft-store");
    const { createDesktopPerWindowProjectionBridge } =
      await import("@/lib/windows/per-window-projection-debounce");
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update(windowId, patch),
    });
    landing.setLandingDraftDesktopProjectionBridge(projection);
    landing.applyLandingDraftDesktopProjection(
      windows.landingProjection(windowId),
    );
    return {
      landing,
      mirror,
      projection,
      close: () => {
        projection.dispose();
        landing.setLandingDraftDesktopProjectionBridge(null);
      },
    };
  }

  it("switches both windows' mirror sessions and keeps an unsent edit for its original account", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    const { windows } = await openWindowFile(main);
    const legacyId = "saved-before-account-ownership";
    const legacyContent = doc("A's saved local-only draft");
    await windows.update("w0", {
      landingDrafts: [
        { ...BEFORE_CLEAR, id: legacyId, content: legacyContent },
      ],
    });
    await windows.setLandingAccount(null);
    expect(windows.landingProjection("w0").landingDrafts).toEqual([]);
    await windows.setLandingAccount(ACCOUNT_A);
    const entry = { ...mockLocalHostEntry, hostId: "host-1" };
    const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: {},
    });
    const host = new HostClient({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (id) => (id === entry.hostId ? entry : null),
      messenger,
    });
    const hostRow = (
      accountId: string,
    ): Extract<DraftDocument, { kind: "landing" }> => ({
      draftId: `draft-${accountId}`,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: entry.hostId,
      origin: "own",
      adoption: { state: "adopted", hostId: entry.hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: doc(accountId),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });
    let listed = hostRow(ACCOUNT_A);
    messenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
      drafts: [listed],
      tombstones: [],
      snapshotSeq: listed.revision,
    }));
    messenger.setHandlerAtVersion(
      "drafts.upsert",
      callerVersion,
      ({ draft }) => {
        if (draft.kind !== "landing")
          throw new Error("expected a landing upsert");
        listed = { ...listed, ...draft, revision: listed.revision + 1 };
        return { draft: listed };
      },
    );
    const setHostAccount = (accountId: string): void => {
      host.setRequestContext(
        createRequestContextFixture({
          identity: {
            userId: accountId,
            username: accountId,
            providerHandle: null,
          },
          origin: "renderer",
        }),
      );
    };
    setHostAccount(ACCOUNT_A);
    const open = async (windowId: string) => {
      await launchDesktopDraftWindow(main, windowId, null);
      const landing = await import("@/stores/home/landing-draft-store");
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
      const { createDesktopPerWindowProjectionBridge } =
        await import("@/lib/windows/per-window-projection-debounce");
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update(windowId, patch),
      });
      const setAccount = (accountId: string): void =>
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: accountId, username: accountId },
        });
      setAccount(ACCOUNT_A);
      landing.setLandingDraftDesktopProjectionBridge(projection);
      landing.applyLandingDraftDesktopProjection(
        windows.landingProjection(windowId),
      );
      const project = (change: {
        windowId: string;
        origin: string;
        snapshot: DesktopPerWindowSnapshot;
      }): void => {
        if (change.windowId === windowId && change.origin !== "update")
          landing.applyLandingDraftDesktopProjection(change.snapshot);
      };
      windows.on("change", project);
      const args = {
        hostId: entry.hostId,
        client: host.createRequester(entry),
        streamClient: fakeDraftStreamClient(),
        timing: { debounceMs: 10_000, maxWaitMs: 10_000 },
      };
      const drafts = () => landing.useLandingDraftStore.getState().drafts;
      const hold = () => mirror.holdDraftMirrorSession(args);
      const converge = async () => {
        const session = mirror.acquireDraftMirrorSession(args);
        try {
          await session.refresh();
        } finally {
          mirror.releaseDraftMirrorSession(entry.hostId);
        }
      };
      return {
        drafts,
        setAccount,
        hold,
        mirrorMounted: () => mirror.hasDraftMirrorSession(entry.hostId),
        converge,
        projection,
        edit: (id: string, content: JsonContent) =>
          landing.useLandingDraftStore
            .getState()
            .setDraftContent(id, content, null),
        close: () => {
          windows.off("change", project);
          projection.dispose();
          landing.setLandingDraftDesktopProjectionBridge(null);
          mirror.resetDraftMirrorCoordinatorForTests();
        },
      };
    };

    const first = await open("w0");
    const second = await open("w1");
    try {
      const releaseOld = [first.hold(), second.hold()];
      for (const renderer of [first, second]) await renderer.converge();
      const outgoingId = listed.draftId;
      const unsent = doc("A's edit that has not reached the host");
      first.edit(outgoingId, unsent);
      await first.projection.flush();
      await second.projection.flush();

      // Each renderer can hear main's new projection on either side of auth.
      second.setAccount(ACCOUNT_B);
      expect(second.drafts()).toEqual([]);
      await windows.setLandingAccount(ACCOUNT_B);
      first.setAccount(ACCOUNT_B);
      expect(first.drafts()).toEqual([]);
      listed = hostRow(ACCOUNT_B);
      setHostAccount(ACCOUNT_B);
      const releaseIncoming = [first.hold(), second.hold()];
      for (const release of releaseOld) release();
      for (const renderer of [first, second]) {
        expect(renderer.mirrorMounted()).toBe(true);
        await renderer.converge();
        expect(renderer.drafts().map(({ id }) => id)).toEqual([listed.draftId]);
        await renderer.projection.flush();
      }
      expect(
        messenger.calls.filter(({ method }) => method === "drafts.upsert"),
      ).toEqual([]);
      for (const release of releaseIncoming) release();

      listed = hostRow(ACCOUNT_A);
      setHostAccount(ACCOUNT_A);
      await windows.setLandingAccount(ACCOUNT_A);
      first.setAccount(ACCOUNT_A);
      second.setAccount(ACCOUNT_A);
      expect(first.drafts()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: outgoingId,
            content: unsent,
            draftAccountId: ACCOUNT_A,
          }),
          expect.objectContaining({
            id: legacyId,
            content: legacyContent,
            draftAccountId: ACCOUNT_A,
          }),
        ]),
      );
      await first.converge();
      expect(
        messenger.calls.filter(({ method }) => method === "drafts.upsert"),
      ).toMatchObject([
        {
          authority: { bearer: { identity: { userId: ACCOUNT_A } } },
          params: {
            draft: { draftId: outgoingId, portable: { content: unsent } },
          },
        },
      ]);
    } finally {
      first.close();
      second.close();
      host.dispose();
    }
  });

  it.each([
    "older live row",
    "newer live row",
    "tombstone",
    "older live row with a restart before upload",
  ] as const)(
    "reconciles a saved draft with a host %s and keeps the result after restart",
    async (hostState) => {
      vi.useRealTimers();
      const main = await launchMain();
      const draftId = "7d96d320-7484-4c1f-8d17-a7580d6f774e";
      const windowId = "w0";
      const localContent = doc("typed while the host was offline");
      const lastTouchedAt = 1_796_391_533_704;
      windowsDirectory = await mkdtemp(join(tmpdir(), "traycer-windows-"));
      await writeFile(
        join(windowsDirectory, "desktop-windows.json"),
        JSON.stringify({
          version: 2,
          ownership: [],
          windows: {
            [windowId]: {
              landingDrafts: [
                {
                  id: draftId,
                  content: localContent,
                  selection: { from: 2, to: 2 },
                  lastTouchedAt,
                  settings: null,
                  composerMode: "chat",
                  workspace: null,
                  closed: false,
                  accountFollowsDefault: true,
                },
              ],
              activeLandingDraftId: draftId,
            },
          },
        }),
      );
      let activeMain = main;
      let renderer = await openLandingRenderer(main, windowId);
      const { EMPTY_LANDING_DRAFT_CONTENT } =
        await import("@/stores/home/landing-draft-content");
      const reopens =
        hostState === "older live row with a restart before upload";
      const keepsLocal = hostState.startsWith("older live row");
      const hostContent =
        hostState === "newer live row"
          ? doc("edited on the host later")
          : EMPTY_LANDING_DRAFT_CONTENT;
      const entry = { ...mockLocalHostEntry, hostId: "host-1" };
      let document: Extract<DraftDocument, { kind: "landing" }> = {
        draftId,
        kind: "landing",
        target: { epicId: null, chatId: null, blockId: null },
        revision: 1,
        lastTouchedAt:
          hostState === "newer live row"
            ? lastTouchedAt + 40_000
            : lastTouchedAt - 40_000,
        workspace: null,
        supersedes: null,
        ownerHostId: entry.hostId,
        origin: "own",
        adoption: { state: "adopted", hostId: entry.hostId },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
        portable: {
          content: hostContent,
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          closed: false,
        },
      };
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {},
      });
      const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
      messenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
        drafts: hostState === "tombstone" ? [] : [document],
        tombstones: hostState === "tombstone" ? [{ draftId, revision: 2 }] : [],
        snapshotSeq: 2,
      }));
      messenger.setHandlerAtVersion(
        "drafts.upsert",
        callerVersion,
        ({ draft }) => {
          if (draft.kind !== "landing")
            throw new Error("expected a landing upsert");
          document = { ...document, ...draft, revision: document.revision + 1 };
          return { draft: document };
        },
      );
      const host = new HostClient({
        registry: hostRpcRegistry,
        invalidator: createHostQueryInvalidator(new QueryClient()),
        findHostById: (id) => (id === entry.hostId ? entry : null),
        messenger,
      });
      const account = ACCOUNT_A;
      host.setRequestContext(
        createRequestContextFixture({
          identity: {
            userId: account,
            username: account,
            providerHandle: null,
          },
          origin: "renderer",
        }),
      );
      try {
        expect(
          renderer.landing.useLandingDraftStore.getState().drafts[0]?.content,
        ).toEqual(localContent);
        if (reopens) {
          renderer.landing.applyLandingHostDocument(document, hostContent);
          await renderer.projection.flush();
          renderer.close();
          await main.quit();
          activeMain = await launchMain();
          renderer = await openLandingRenderer(activeMain, windowId);
          expect(renderer.landing.landingDraftIsDirty(draftId)).toBe(true);
        }
        const session = renderer.mirror.acquireDraftMirrorSession({
          hostId: entry.hostId,
          streamClient: fakeDraftStreamClient(),
          timing: undefined,
          client: host.createRequester(entry),
        });
        await session.refresh();
        await renderer.projection.flush();
        await activeMain.quit();
        const next = await launchMain();
        const reopened = await openWindowFile(next);
        const savedDrafts = reopened.windows.get(windowId).landingDrafts;
        expect(savedDrafts).toMatchObject(
          hostState === "tombstone"
            ? []
            : [
                {
                  id: draftId,
                  content: keepsLocal ? localContent : hostContent,
                },
              ],
        );
        expect(
          messenger.calls.filter(({ method }) => method !== "drafts.list"),
        ).toMatchObject(
          keepsLocal
            ? [
                {
                  method: "drafts.upsert",
                  params: {
                    draft: {
                      draftId,
                      revision: reopens ? 0 : 1,
                      lastTouchedAt,
                      portable: { content: localContent },
                    },
                  },
                },
              ]
            : [],
        );
      } finally {
        renderer.mirror.releaseDraftMirrorSession(entry.hostId);
        host.dispose();
        renderer.close();
      }
    },
  );
});

describe("landing draft folders during an import index hold", () => {
  const hostId = "host-1";
  const savedFolders = ["/last-folder", "/last-repo"];
  const folder = (path: string) => ({
    path,
    name: path.slice(1),
    repoIdentifier: null,
    hostId,
  });

  async function launchWithHeldFolders(holdFolderRead: boolean): Promise<{
    main: DesktopStateTestMain;
    recover: () => Promise<void>;
  }> {
    const earlier = await launchMain();
    await launchDesktopDraftWindow(earlier, "w0", null);
    const { useWorkspaceFoldersStore } =
      await import("@/stores/workspace/workspace-folders-store");
    const savedHost = holdFolderRead ? "other-host" : hostId;
    useWorkspaceFoldersStore.getState().addResolvedFolders(
      savedHost,
      savedFolders.map((path) => ({ ...folder(path), hostId: savedHost })),
    );
    await earlier.quit();

    let readable = false;
    let foldersReadable = !holdFolderRead;
    const main = await DesktopStateTestMain.createIn(
      directory,
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        readFile: (path) =>
          (!readable && path.endsWith("/import.json")) ||
          (!foldersReadable && path.endsWith("/workspace-folders.json"))
            ? Promise.reject(
                Object.assign(new Error("unreadable index"), {
                  code: "EACCES",
                }),
              )
            : nodeDesktopStateFs.readFile(path),
      },
    );
    mains.push(main);
    return {
      main,
      recover: async () => {
        readable = true;
        await main.flush();
        if (!foldersReadable) {
          foldersReadable = true;
          await main.flush();
        }
      },
    };
  }

  it.each(["sibling", "own", "sibling with late folder read"] as const)(
    "uses recovered folder memory only for an untouched draft ($0 pick)",
    async (picker) => {
      vi.useRealTimers();
      const { main, recover } = await launchWithHeldFolders(
        picker === "sibling with late folder read",
      );
      const { disk, windows } = await openWindowFile(main);
      await launchDesktopDraftWindow(main, "w2", null);
      const w2 = (await import("@/stores/workspace/workspace-folders-store"))
        .useWorkspaceFoldersStore;
      await launchDesktopDraftWindow(main, "w0", null);
      const {
        applyLandingDraftDesktopProjection,
        setLandingDraftDesktopProjectionBridge,
        useLandingDraftStore,
      } = await import("@/stores/home/landing-draft-store");
      const { useWorkspaceFoldersStore, selectWorkspaceFoldersBucket } =
        await import("@/stores/workspace/workspace-folders-store");
      const { useSelectionAuthorityStore } =
        await import("@/stores/host/selection-authority-store");
      const { onPreferenceLedgerReady, preferenceLedgerHeld } =
        await import("@/lib/persist/preference-storage");
      const { createDesktopPerWindowProjectionBridge } =
        await import("@/lib/windows/per-window-projection-debounce");
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update("w0", patch),
      });
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(windows.landingProjection("w0"));
      useSelectionAuthorityStore.setState({
        attached: true,
        effectiveHostId: hostId,
      });
      const draft = useLandingDraftStore.getState();
      const id = draft.createDraft(null);
      draft.setDraftContent(id, doc("typed during the hold"), null);
      const rows = () => useLandingDraftStore.getState().drafts;
      const seed = () => {
        for (const row of rows()) draft.seedUnseededDraft(row.id, hostId);
      };
      // Let the draft consume every folder broadcast before the next arrives,
      // as a composer can do between Electron IPC deliveries.
      const stopFolders = useWorkspaceFoldersStore.subscribe(seed);
      const stopLedger = onPreferenceLedgerReady(seed);
      const pickedFolder = folder("/picked");
      let uneditedId = id;
      try {
        expect(preferenceLedgerHeld()).toBe(true);
        if (picker !== "own") {
          w2.getState().addResolvedFolders(hostId, [pickedFolder]);
          w2.getState().removeFolder(hostId, pickedFolder.path);
        } else {
          useWorkspaceFoldersStore
            .getState()
            .addResolvedFolders(hostId, [pickedFolder]);
          draft.addDraftResolvedFolders(id, [pickedFolder]);
          uneditedId = draft.createDraft(null);
        }
        await projection.flush();
        await recover();
        await projection.flush();
        await disk.flush();

        const defaults =
          picker === "sibling with late folder read" ? [] : savedFolders;
        const remembered =
          picker === "own" ? [...defaults, pickedFolder.path] : defaults;
        expect(
          selectWorkspaceFoldersBucket(
            useWorkspaceFoldersStore.getState(),
            hostId,
          ).folders,
        ).toEqual(remembered);
        const reopened = (await openWindowFile(main)).windows.get(
          "w0",
        ).landingDrafts;
        expect(reopened.find((row) => row.id === uneditedId)).toMatchObject({
          workspace: { folders: remembered },
        });
        expect(reopened.find((row) => row.id === id)).toMatchObject({
          content: doc("typed during the hold"),
          workspace: {
            folders: picker === "own" ? [pickedFolder.path] : remembered,
          },
        });
      } finally {
        stopLedger();
        stopFolders();
        projection.dispose();
        setLandingDraftDesktopProjectionBridge(null);
        await disk.flush();
      }
    },
  );
});

describe("durable chat composer drafts", () => {
  it("brings a typed draft back after Chromium loses its Local Storage", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("unsent"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(doc("unsent"));
  });

  it("keeps a pasted image and the caret this window holds when the record becomes known late", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w1", () => undefined);
    const composer = late.window.composer.useComposerDraftStore;
    const caret = { from: 3, to: 3 };
    composer.getState().setSnapshot(ADDRESS, pendingImageDoc("see"), caret);
    const modal = late.window.newConversations.useNewConversationModalStore;
    modal.getState().setContent(ADDRESS.epicId, pendingImageDoc("new agent"));
    modal.getState().setSelection(ADDRESS.epicId, caret);

    await late.attach();

    const row = composer.getState().drafts[chatDraftKey(ADDRESS)];
    expect(row?.content).toEqual(pendingImageDoc("see"));
    expect(row?.selection).toEqual(caret);
    const patch = modal.getState().draftPatchesByEpicId[ADDRESS.epicId];
    expect(patch?.content).toEqual(pendingImageDoc("new agent"));
    expect(patch?.selection).toEqual(caret);

    // The ingest stores the bytes and writes the node by hash: the record
    // then names it.
    composer.getState().setSnapshot(ADDRESS, imageDoc(IMAGE_HASH, "w1"), null);
    await main.flush();
    const record = await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    );
    expect(record).toContain(IMAGE_HASH);
  });

  it("keeps a draft nested deeper than a record may nest", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, deepDoc("deep"), null);
    first.newConversations.useNewConversationModalStore
      .getState()
      .setContent(ADDRESS.epicId, deepDoc("deep new agent"));
    await readAccountBoxes(first, ACCOUNT_A);
    first.bots.useBotDraftsStore.getState().typeThreadBox(BOT, ANCHOR, {
      text: "deep",
      content: deepDoc("deep box"),
      held: [],
    });
    await vi.advanceTimersByTimeAsync(
      first.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(deepDoc("deep"));
    expect(
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(deepDoc("deep new agent"));
    expect(
      (await readAccountBoxes(next.window, ACCOUNT_A))[BOT]?.[ANCHOR]?.content,
    ).toEqual(deepDoc("deep box"));
  });

  it("imports the Local Storage drafts once, and never again", async () => {
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("from before"),
              selection: null,
              draftId: "draft-1",
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w1",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c1", null)],
      }),
    );
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "bot draft",
                content: null,
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(composerText(first, ADDRESS)).toEqual(doc("from before"));
    expect(
      first.composer.useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
          (record) => record.annotationId,
        ),
    ).toEqual(["c1"]);
    expect(
      (await readAccountBoxes(first, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("bot draft");
    // The imported keys and the sources folded into them are gone.
    expect(draftKeysInLocalStorage()).toEqual([]);
    await main.flush();

    // An older build writes Local Storage again: the next launch keeps the
    // imported drafts and imports none of it.
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "older build",
                content: null,
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    await main.quit();
    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    expect(
      (await readAccountBoxes(second, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("bot draft");
  });

  it("removes a fence it moved to its new id once that fence completes", async () => {
    const legacyId = `${LEGACY_COMPOSER_DRAFT_ID_PREFIX}chat-legacy`;
    const derivedId = migratedLegacyComposerDraftId(legacyId);
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {},
          pendingSubmittedDraftDeletes: {
            [legacyId]: { hostId: "host-1", retract: false },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(
      Object.keys(
        first.composer.useComposerDraftStore.getState()
          .pendingSubmittedDraftDeletes,
      ),
    ).toEqual([derivedId]);
    first.composer.useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(derivedId);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.composer.useComposerDraftStore.getState()
        .pendingSubmittedDraftDeletes,
    ).toEqual({});
  });

  it("keeps a row a read drops from memory: rows leave the record only by name", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("kept"), null);
    first.composer.useComposerDraftStore.setState({ drafts: {} });
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(OTHER_ADDRESS, doc("other"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(doc("kept"));
    expect(composerText(next.window, OTHER_ADDRESS)).toEqual(doc("other"));
  });

  it("removes one window's canvas annotation and keeps another window's for the same chat", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w1",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c1", null)],
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w2",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c2", null)],
      }),
    );
    const main = await launchMain();
    const w1 = await openDraftWindow(main, "w1");
    w1.composer.useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(ADDRESS, "c1");
    await main.flush();

    const relaunched = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      relaunched.window.composer.useComposerDraftStore.getState().drafts[
        chatDraftKey(ADDRESS)
      ]?.browserAnnotations ?? [],
    ).toEqual([]);
    const w2 = await openDraftWindow(relaunched.main, "w2");
    expect(
      w2.composer.useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
          (record) => record.annotationId,
        ),
    ).toEqual(["c2"]);
  });
});

describe("durable interview and new-agent drafts", () => {
  const ANSWER = {
    questionIdentity: "q-1",
    selected: ["Yes"],
    selectedOptionIndices: [0],
    otherText: "typed answer",
    otherSelected: true,
  };

  it("brings them back after Chromium loses its Local Storage", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    first.newConversations.useNewConversationModalStore
      .getState()
      .setContent(ADDRESS.epicId, doc("new agent draft"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.answers,
    ).toEqual([ANSWER]);
    expect(
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(doc("new agent draft"));
  });

  it("does not rewrite a mirrored new-agent draft with an image on restart", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    const document: DraftDocument = {
      kind: "new-chat",
      draftId: "nc-host",
      target: { epicId: ADDRESS.epicId, chatId: null, blockId: null },
      revision: 4,
      lastTouchedAt: 100,
      workspace: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      supersedes: null,
      portable: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "imageAttachment",
                  attrs: {
                    contentHash: IMAGE_HASH,
                    mimeType: "image/png",
                    size: 12,
                  },
                },
              ],
            },
          ],
        },
        selection: { from: 1, to: 1 },
        runSettings: null,
        composerMode: "chat",
        blobHashes: [IMAGE_HASH],
        closed: false,
      },
    };
    expect(first.newConversations.applyNewChatHostDocument(document)).toBe(
      true,
    );
    await main.flush();
    const before = await readFile(
      join(main.directory, "new-conversation-drafts.json"),
      "utf8",
    );

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const store = next.window.newConversations;
    expect(
      store.applyNewChatHostDocument({
        ...structuredClone(document),
        revision: 0,
        origin: "replica",
      }),
    ).toBe(true);
    expect(store.applyNewChatHostDocument(structuredClone(document))).toBe(
      true,
    );
    store.newChatDraftRememberSynced(
      document.draftId,
      document.revision,
      Number.POSITIVE_INFINITY,
    );
    await next.main.flush();
    expect(
      await readFile(
        join(next.main.directory, "new-conversation-drafts.json"),
        "utf8",
      ),
    ).toBe(before);
  });

  it("imports them from Local Storage once", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:interview-drafts-by-task:${chatDraftKey(ADDRESS)}:block-1`,
      JSON.stringify({ pageIndex: 0, answers: [ANSWER], draftId: "iv-1" }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:new-conversation-drafts",
      JSON.stringify({
        state: {
          draftPatchesByEpicId: {
            [ADDRESS.epicId]: { content: doc("from before"), draftId: "nc-1" },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-1");
    expect(
      first.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.content,
    ).toEqual(doc("from before"));
    expect(draftKeysInLocalStorage()).toEqual([]);

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-1");
  });

  it.each(["chat", "terminal"])(
    "imports a 1.5.x new-agent draft kept in %s mode as the draft the window shows",
    async (composerMode) => {
      window.localStorage.setItem(
        "traycer-gui-app:new-conversation-drafts",
        JSON.stringify({
          state: {
            draftPatchesByEpicId: {
              [ADDRESS.epicId]: {
                content: doc("from 1.5.x"),
                selection: null,
                settings: null,
                composerMode,
                workspace: null,
                draftId: "nc-1",
              },
            },
          },
          version: 1,
        }),
      );
      const main = await launchMain();
      const { newConversations } = await openDraftWindow(main, "w1");
      const store = newConversations.useNewConversationModalStore;
      const shown = store.getState().draftPatchesByEpicId[ADDRESS.epicId];
      if (shown === undefined) throw new Error("the draft was not imported");
      expect(shown.content).toEqual(doc("from 1.5.x"));
      await main.flush();
      const file = join(main.directory, "new-conversation-drafts.json");
      const imported = await readFile(file, "utf8");
      expect(imported).toContain("from 1.5.x");
      expect(imported).not.toContain("composerMode");

      store.getState().setContent(ADDRESS.epicId, doc("edited"));
      await main.flush();
      const saved = await readFile(file, "utf8");
      expect(saved).toContain("edited");
      expect(saved).not.toContain("composerMode");
    },
  );

  it("removes a new-agent draft only when it is cleared", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    const store = first.newConversations.useNewConversationModalStore;
    store.getState().setContent("epic-kept", doc("kept"));
    store.getState().setContent("epic-sent", doc("sent"));
    store.getState().clearDraft("epic-sent");
    // A read that drops a draft from memory removes nothing saved.
    store.setState({ draftPatchesByEpicId: {} });
    store.getState().setContent("epic-other", doc("other"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const patches =
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId;
    expect(Object.keys(patches).toSorted()).toEqual([
      "epic-kept",
      "epic-other",
    ]);
  });
});

describe("drafts an earlier build left in Local Storage", () => {
  const ANSWER = {
    questionIdentity: "q-1",
    selected: ["Yes"],
    selectedOptionIndices: [0],
    otherText: "typed answer",
    otherSelected: true,
  };
  const INTERVIEW_SOURCE = `traycer-gui-app:interview-drafts-by-task:${chatDraftKey(ADDRESS)}:block-1`;

  function writeInterviewSource(draftId: string): void {
    window.localStorage.setItem(
      INTERVIEW_SOURCE,
      JSON.stringify({ pageIndex: 0, answers: [], draftId }),
    );
  }

  /** A main whose writes to a file matching `pattern` wait for `release`. */
  async function launchHoldingWrites(pattern: RegExp): Promise<{
    main: DesktopStateTestMain;
    held: Promise<void>;
    release: () => void;
  }> {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const main = await DesktopStateTestMain.createIn(
      directory === "" ? await mkdtemp(join(tmpdir(), "drafts-")) : directory,
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          if (pattern.test(path)) {
            reached.resolve();
            await gate.promise;
          }
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    directory = main.directory;
    mains.push(main);
    return { main, held: reached.promise, release: () => gate.resolve() };
  }

  /** The ledger's mark of the drafts family, as the folder holds it. */
  function draftsMark(): Promise<{ generation: number } | undefined> {
    return readLegacyMark(directory, "drafts");
  }

  /** What a stop after the destination's write and before the stage's proven removal leaves. */
  async function putBackStage(batch: unknown): Promise<void> {
    const mark = await draftsMark();
    if (mark === undefined) throw new Error("the drafts are not marked");
    await writeLegacyStage(directory, "drafts", mark.generation, batch);
  }

  it("never takes in drafts an older build wrote after the drafts were taken in, and deletes them unread", async () => {
    writeOlderBuildBotDrafts(ACCOUNT_A, { [ANCHOR]: "first" });
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("kept"), null);
    await main.quit();
    // Downgraded: the older build writes its own keys again.
    writeOlderBuildBotDrafts(ACCOUNT_A, {
      [ANCHOR]: "older edit",
      "anchor-2": "older new",
    });
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(OTHER_ADDRESS)]: {
              content: doc("older new"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    const read = vi.spyOn(Storage.prototype, "getItem");

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling, "No, bring 1.5.x drafts once": nothing after the mark.
    const boxes = await readAccountBoxes(second, ACCOUNT_A);
    expect(boxes[BOT]?.[ANCHOR]?.text).toBe("first");
    expect(boxes[BOT]?.["anchor-2"]).toBeUndefined();
    expect(composerText(second, ADDRESS)).toEqual(doc("kept"));
    expect(composerText(second, OTHER_ADDRESS)).toBeUndefined();
    expect(draftKeysInLocalStorage()).toEqual([]);
    expect(
      read.mock.calls.filter(([key]) =>
        /bot-box-drafts:|composer-drafts-by-task/u.test(key),
      ),
    ).toEqual([]);
  });

  it("takes in none of them after main accepted the Clear and quit before Chromium's sweep, and removes them", async () => {
    writeInterviewSource("iv-before-clear");
    writeOlderBuildBotDrafts(ACCOUNT_A, { [ANCHOR]: "before the clear" });
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("composer text before the clear"),
              selection: null,
              draftId: "draft-before-clear",
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    await main.service.clear({ requestId: "clear" });
    await main.quit();

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(composerText(relaunched, ADDRESS)).toBeUndefined();
    await next.flush();
    expect(
      (await readdir(next.directory)).includes("composer-drafts-by-task.json")
        ? await readFile(
            join(next.directory, "composer-drafts-by-task.json"),
            "utf8",
          )
        : "",
    ).not.toContain("composer text before the clear");
    expect(window.localStorage.getItem(COMPOSER_KEY)).toBeNull();
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
    expect(
      (await readAccountBoxes(relaunched, ACCOUNT_A))[BOT]?.[ANCHOR],
    ).toBeUndefined();
    expect(window.localStorage.getItem(INTERVIEW_SOURCE)).toBeNull();
    await next.flush();

    const after = await relaunchAfterChromiumLoss(next, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
  });

  it("waits for the first launch's import when Clear is pressed during it, then empties everything", async () => {
    writeInterviewSource("iv-first-launch");
    writeOlderBuildBotDrafts(ACCOUNT_A, { [ANCHOR]: "first launch" });
    const { main, held, release } = await launchHoldingWrites(
      /legacy-drafts\.staged/u,
    );
    const opening = launchDesktopDraftWindow(main, "w1", null);
    await held;
    let cleared = false;
    const clear = main.service.clear({ requestId: "clear" }).then(() => {
      cleared = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    // The Clear waits for the import's own commit, in the same lane.
    expect(cleared).toBe(false);
    release();
    await opening;
    await clear;
    await main.flush();

    const after = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
    expect(
      (await readAccountBoxes(after.window, ACCOUNT_A))[BOT]?.[ANCHOR],
    ).toBeUndefined();
  });

  it("takes in every source whatever room Local Storage has", async () => {
    writeOlderBuildBotDrafts(ACCOUNT_A, { [ANCHOR]: "near quota" });
    writeInterviewSource("iv-near-quota");
    const setItem = Storage.prototype.setItem.bind(window.localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === "traycer-gui-app:bot-box-drafts-by-account") {
          throw new DOMException("full", "QuotaExceededError");
        }
        setItem(key, value);
      });
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    full.mockRestore();
    expect(
      (await readAccountBoxes(first, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("near quota");
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-near-quota");
    await main.quit();

    // The next launch reads nothing of it again.
    const roomy = await launchMain();
    expect(
      (await readAccountBoxes(await openDraftWindow(roomy, "w1"), ACCOUNT_A))[
        BOT
      ]?.[ANCHOR]?.text,
    ).toBe("near quota");

    const after = await relaunchAfterChromiumLoss(roomy, "w1");
    expect(
      (await readAccountBoxes(after.window, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("near quota");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-near-quota");
  });

  it("keeps the sources until the drafts are on disk, and takes them in at the next launch", async () => {
    writeInterviewSource("iv-unsaved");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("unsaved"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    // Main cannot write the draft records; the app is killed before it can.
    const failing = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          if (/(interview|composer)-drafts-by-task/u.test(path)) {
            throw new Error("EIO");
          }
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    directory = failing.directory;
    mains.push(failing);
    await openDraftWindow(failing, "w1");
    expect(window.localStorage.getItem(INTERVIEW_SOURCE)).not.toBeNull();
    expect(window.localStorage.getItem(COMPOSER_KEY)).not.toBeNull();

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-unsaved");
    expect(composerText(relaunched, ADDRESS)).toEqual(doc("unsaved"));
    expect(draftKeysInLocalStorage()).toEqual([]);
  });

  it("keeps a draft removed after the import gone when main stopped before the stage's removal was proven", async () => {
    writeInterviewSource("iv-removed");
    writeOlderBuildBotDrafts(ACCOUNT_A, { [ANCHOR]: "whole record" });
    const sources: Record<string, string> = {};
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key !== null) sources[key] = window.localStorage.getItem(key) ?? "";
    }
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    // A named removal, and a whole record's.
    first.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await main.flush();
    await main.service.removeItem({
      requestId: "remove-bot-boxes",
      id: { key: "traycer-gui-app:bot-box-drafts-by-account", accountId: null },
      clearRevision: main.service.publishedClearRevision(),
    });
    await main.quit();
    // The batch the import staged, still there after the crash.
    for (const [key, value] of Object.entries(sources))
      window.localStorage.setItem(key, value);
    const { importLegacyLocalStorage } =
      await import("@/lib/persist/desktop-draft-import");
    let staged: unknown = null;
    await importLegacyLocalStorage(
      {
        importLegacy: (request) => {
          if (request.family === "drafts" && request.scan.kind === "complete")
            staged = request.scan.batch;
          return Promise.resolve({ kind: "kept", revision: 0 });
        },
      },
      window.localStorage,
    );
    await putBackStage(staged);

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
    expect(
      (await readAccountBoxes(relaunched, ACCOUNT_A))[BOT]?.[ANCHOR],
    ).toBeUndefined();
    expect(await readdir(directory)).not.toContain("legacy-drafts.staged.json");
  });

  it("brings a hidden 1.5.x draft across once, after a draft at its address was written and removed", async () => {
    // Chromium shows an empty view on the first upgraded launch.
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    await main.flush();
    first.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await main.quit();
    expect(await draftsMark()).toBeUndefined();
    // A later launch's view shows the 1.5.x copy at that address.
    writeInterviewSource("iv-hidden");

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling on (A), "Yes, bring it across once".
    expect(
      second.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-hidden");
    second.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await next.flush();
    // Seen again in Chromium: once is once.
    writeInterviewSource("iv-hidden");
    const after = await relaunchAfterChromiumLoss(next, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
  });

  it("marks nothing at a launch that could not read Local Storage, and brings its 1.5.x drafts across at the next", async () => {
    writeInterviewSource("iv-late");
    const unreadable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("SecurityError");
      });
    const main = await launchMain();
    await openDraftWindow(main, "w1");
    await main.quit();
    unreadable.mockRestore();
    expect(await draftsMark()).toBeUndefined();

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling, "Yes, bring it across once".
    expect(
      second.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-late");
    expect(await draftsMark()).toBeDefined();
  });

  it("serves main's draft at an address and takes the rest in when the mark failed the launch before", async () => {
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: { content: doc("1.5.x"), selection: null },
            [chatDraftKey(OTHER_ADDRESS)]: {
              content: doc("1.5.x other"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    let ledgerFails = true;
    const failing = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          // The ledger's temp file: its rename never happens.
          if (ledgerFails && /[/\\]import\.\d+\.\d+\.tmp$/u.test(path))
            throw new Error("EIO");
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    directory = failing.directory;
    mains.push(failing);
    const first = await openDraftWindow(failing, "w1");
    expect(composerText(first, ADDRESS)).toBeUndefined();
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("typed this launch"), null);
    ledgerFails = false;
    await failing.flush();
    expect(draftKeysInLocalStorage()).toContain(COMPOSER_KEY);
    await failing.quit();

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Main's row wins at its address; the rest is taken in, once.
    expect(composerText(second, ADDRESS)).toEqual(doc("typed this launch"));
    expect(composerText(second, OTHER_ADDRESS)).toEqual(doc("1.5.x other"));
    expect(draftKeysInLocalStorage()).toEqual([]);
  });

  it("takes in a draft from before drafts were kept by task when Local Storage has no room to move it", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:composer-drafts",
      JSON.stringify({
        state: {
          drafts: {
            [ADDRESS.chatId]: {
              content: doc("kept by chat"),
              selection: null,
              draftId: "draft-by-chat",
              targetEpicId: ADDRESS.epicId,
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      `traycer-gui-app:interview-drafts:${ADDRESS.chatId}:block-1`,
      JSON.stringify({
        pageIndex: 0,
        answers: [],
        draftId: "iv-by-chat",
        targetEpicId: ADDRESS.epicId,
      }),
    );
    const setItem = Storage.prototype.setItem.bind(window.localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (
          key === COMPOSER_KEY ||
          key.startsWith("traycer-gui-app:interview-drafts-by-task")
        ) {
          throw new DOMException("full", "QuotaExceededError");
        }
        setItem(key, value);
      });
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    full.mockRestore();
    expect(composerText(first, ADDRESS)).toEqual(doc("kept by chat"));
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-by-chat");
    // The retired keys go once their drafts are the main process's.
    expect(draftKeysInLocalStorage()).toEqual([]);
    await main.flush();

    const after = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(after.window, ADDRESS)).toEqual(doc("kept by chat"));
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-by-chat");
  });
});

describe("durable bot box drafts", () => {
  it("brings a box draft back after Chromium loses its Local Storage, and keeps it through sign-out", async () => {
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    await readAccountBoxes(first, ACCOUNT_A);
    await typeInBox(first, "unsent to the bot");
    // Signing out retires the account: its drafts stay for its next sign-in.
    first.bots.useBotDraftsStore
      .getState()
      .retire(
        (kept) => kept ?? { text: "", content: null, seedId: 0, replyTo: null },
        null,
      );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      (await readAccountBoxes(next.window, ACCOUNT_A))[BOT]?.[ANCHOR]?.text,
    ).toBe("unsent to the bot");
  });

  it("serves another account's drafts to a window that switches to it", async () => {
    const main = await launchMain();
    const w1 = await openDraftWindow(main, "w1");
    await readAccountBoxes(w1, ACCOUNT_B);
    await typeInBox(w1, "b's draft");
    await main.flush();

    const w2 = await openDraftWindow(main, "w2");
    await readAccountBoxes(w2, ACCOUNT_A);
    w2.bots.useBotDraftsStore
      .getState()
      .retire(
        (kept) => kept ?? { text: "", content: null, seedId: 0, replyTo: null },
        { userId: ACCOUNT_B },
      );
    expect((await readAccountBoxes(w2, ACCOUNT_B))[BOT]?.[ANCHOR]?.text).toBe(
      "b's draft",
    );
  });

  it("keeps an image reference when Local Storage and IndexedDB are both lost", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "see",
                content: imageDoc(IMAGE_HASH, "w1"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    await openDraftWindow(main, "w1");
    await main.flush();
    // Chromium loses Local Storage and IndexedDB, the window's image store,
    // together; the next launch edits the box. The reference is written back
    // with the edit, for the bytes to come back to.
    Reflect.set(globalThis, "indexedDB", new IDBFactory());
    const next = await relaunchAfterChromiumLoss(main, "w1");
    await readAccountBoxes(next.window, ACCOUNT_A);
    await vi.waitFor(() => {
      expect(
        next.window.bots.useBotDraftsStore.getState().boxesReading,
      ).toEqual({});
    });
    await typeInBox(next.window, "see more");
    await next.main.flush();

    await next.main.quit();
    const record = await readFile(
      join(next.main.directory, "bot-box-drafts-by-account.json"),
      "utf8",
    );
    expect(record).toContain(IMAGE_HASH);
    expect(record).toContain("see more");
  });
});

describe("image roots of every account and window", () => {
  it("roots another account's bot image and another window's canvas image", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_B}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "",
                content: imageDoc(OTHER_IMAGE_HASH, "w2"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:composer-canvas-annotations-by-task:w2",
      JSON.stringify({
        [chatDraftKey(ADDRESS)]: [canvasAnnotation("c2", WINDOW_IMAGE_HASH)],
      }),
    );
    const main = await launchMain();
    const w1 = await openDraftWindow(main, "w1");
    await readAccountBoxes(w1, ACCOUNT_A);
    const roots = w1.budget.landingLiveImageRootHashes();
    expect(roots.has(OTHER_IMAGE_HASH)).toBe(true);
    expect(roots.has(WINDOW_IMAGE_HASH)).toBe(true);
  });
});

// Owner rulings: "All windows show the clear", and for unsent drafts,
// "Clear them in every window".
describe("Clear local app state", () => {
  const ANSWER = {
    questionIdentity: "q-1",
    selected: ["Yes"],
    selectedOptionIndices: [0],
    otherText: "typed answer",
    otherSelected: true,
  };

  it("empties every window's composer drafts, and a window's next keystroke brings none back", async () => {
    const main = await launchMain();
    const invoking = await openDraftWindow(main, "w1");
    const sibling = await openDraftWindow(main, "w2");
    const drafts = sibling.composer.useComposerDraftStore;
    drafts.getState().setSnapshot(ADDRESS, doc("sibling"), null);
    drafts.getState().setSnapshot(OTHER_ADDRESS, doc("sibling's other"), null);
    invoking.composer.useComposerDraftStore
      .getState()
      .setSnapshot(OTHER_ADDRESS, doc("invoking window"), null);
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(composerText(sibling, ADDRESS)).toBeUndefined();
    expect(composerText(sibling, OTHER_ADDRESS)).toBeUndefined();
    drafts.getState().setSnapshot(ADDRESS, doc("typed after the clear"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(
      doc("typed after the clear"),
    );
    expect(composerText(next.window, OTHER_ADDRESS)).toBeUndefined();
  });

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

  it("resets what a window chose before a clear its retry snapshot tells it of, where a sibling has written the same record since", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { useSettingsStore } =
      await import("@/stores/settings/settings-store");
    useSettingsStore.getState().setTheme("dark");
    const { revision } = await main.service.clear({ requestId: "clear" });
    await main.service.setItem({
      requestId: "sibling-after-the-clear",
      id: { key: "traycer-gui-app:settings", accountId: null },
      clearRevision: revision,
      edit: {
        version: 1,
        fields: [{ kind: "set", path: ["showGreeting"], value: false }],
      },
    });

    await late.attach();
    expect(useSettingsStore.getState().showGreeting).toBe(false);
    expect(useSettingsStore.getState().theme).toBe("system");
  });

  it("reads a bot box written after a clear when the window's read began before it and its retry snapshot tells it of the clear", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { botBoxDraftsKey } = await import("@/lib/persist");
    const bots = late.window.bots.useBotDraftsStore;
    bots.persist.setOptions({ name: botBoxDraftsKey(ACCOUNT_A) });
    void bots.persist.rehydrate();
    const { revision } = await main.service.clear({ requestId: "clear" });
    await main.service.setItem({
      requestId: "sibling-box-after-the-clear",
      id: { key: "traycer-gui-app:bot-box-drafts-by-account", accountId: null },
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
              key: ANCHOR,
              next: JSON.stringify({
                text: "written after the clear",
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

    await late.attach();
    await vi.waitFor(() => {
      expect(bots.getState().ownDraftsRead).toBe(true);
    });
    expect(bots.getState().threadBoxes[BOT]?.[ANCHOR]?.text).toBe(
      "written after the clear",
    );
  });

  it("drops what a window held through a clear its retry snapshot tells it of first, and applies that clear once", async () => {
    await typeThroughClearBeforeAttach("snapshot first");
  });

  it("drops what a window held through a clear whose notice comes before its retry, and applies that clear once", async () => {
    await typeThroughClearBeforeAttach("notice first");
  });

  it("drops what a window held through a clear whose admission it read before its retry snapshot", async () => {
    const main = await launchMain();
    let answerAdmission = (): void => {
      throw new Error("no admission read is waiting");
    };
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
      const read = bridge.admission.bind(bridge);
      bridge.admission = () =>
        new Promise((resolve) => {
          answerAdmission = () => resolve(read());
        });
    });
    const preferences = await import("@/lib/persist/preference-storage");
    late.window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("before the clear"), null);

    const { revision } = await main.service.clear({ requestId: "clear" });
    answerAdmission();
    await vi.waitFor(() => {
      expect(preferences.desktopWriteAdmission()?.clearRevision).toBe(revision);
    });
    await late.attach();
    late.bridge.releaseCleared();
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toBeUndefined();
  });

  it("keeps what a window reloaded after a clear types before its retry attaches", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    await main.service.clear({ requestId: "clear" });

    const reloaded = await openDraftWindowLateAttach(
      main,
      "w2",
      () => undefined,
    );
    reloaded.window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("typed after the reload"), null);
    await reloaded.attach();
    expect(composerText(reloaded.window, ADDRESS)).toEqual(
      doc("typed after the reload"),
    );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(
      doc("typed after the reload"),
    );
  });

  it("empties a window's open composer at once, so its next keystroke brings nothing back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle, EMPTY_COMPOSER_DOC } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    sibling.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("before"), null);
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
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

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    expect(view.result.current.draftHasText).toBe(false);
    view.unmount();
  });

  it("empties an open composer once at a clear the retried open's snapshot tells its window of before the notice", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
      await late.attach();
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    act(() => {
      late.bridge.releaseCleared();
    });

    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("empties an open composer once for its own clear, which both its reply and the broadcast name", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view } = await renderLateComposer(late);
    await act(async () => {
      await late.attach();
    });
    const preferences = await import("@/lib/persist/preference-storage");

    await act(async () => {
      preferences.applyDesktopClear(await preferences.requestDesktopClear());
    });

    expect(preferences.appliedClearCount()).toBe(1);
    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("keeps an open composer when its window first learns the clear revision, and empties it at the next clear", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await late.attach();
    });
    expect(editor.resetContent).not.toHaveBeenCalled();

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    view.unmount();
  });

  it("empties an open composer at a clear whose notice comes before its window's preferences first open", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });

    await act(async () => {
      await late.attach();
    });
    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("applies the first replacement of a chat's draft after the clear", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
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
    const drafts = sibling.composer.useComposerDraftStore;
    act(() => {
      drafts.getState().replaceDraft(ADDRESS, doc("before"), null);
    });

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    act(() => {
      drafts.getState().replaceDraft(ADDRESS, doc("after"), null);
    });
    expect(editor.syncContent).toHaveBeenLastCalledWith(doc("after"), null);
    view.unmount();
  });

  it("ends a read of a box the clear removed, whose image arrives after it, with no box", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "see",
                content: imageDoc(IMAGE_HASH, "w2"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const imageStore = await import("@/lib/composer/landing-image-store");
    const image = Promise.withResolvers<undefined>();
    const imageAsked = Promise.withResolvers<undefined>();
    vi.spyOn(imageStore, "getImageBytes").mockImplementation(() => {
      imageAsked.resolve(undefined);
      return image.promise;
    });
    const read = readAccountBoxes(sibling, ACCOUNT_A);
    await imageAsked.promise;

    await main.service.clear({ requestId: "clear" });
    image.resolve(undefined);
    await read;
    const store = sibling.bots.useBotDraftsStore.getState();
    expect(store.threadBoxes).toEqual({});
    expect(store.boxesReading).toEqual({});

    await typeInBoxAt(sibling, ANCHOR, "typed after the clear");
    await main.flush();
    const next = await relaunchAfterChromiumLoss(main, "w1");
    const boxes = await readAccountBoxes(next.window, ACCOUNT_A);
    expect(boxes[BOT]?.[ANCHOR]?.text).toBe("typed after the clear");
  });

  it("empties every window's new-agent drafts, and a window's next edit brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const store = sibling.newConversations.useNewConversationModalStore;
    store.getState().setContent("epic-1", doc("before"));
    store.getState().setContent("epic-2", doc("other before"));
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(store.getState().draftPatchesByEpicId).toEqual({});
    store.getState().setContent("epic-1", doc("after"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const patches =
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId;
    expect(Object.keys(patches)).toEqual(["epic-1"]);
    expect(patches["epic-1"]?.content).toEqual(doc("after"));
  });

  it("empties every window's interview drafts, and a window's next answer brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const interviews = sibling.interviews;
    interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")).toBe(
      null,
    );
    interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-2", { pageIndex: 0, answers: [ANSWER] });
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBe(null);
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-2")
        ?.answers,
    ).toEqual([ANSWER]);
  });

  it("empties every window's landing drafts and removes them from main's copy of the window", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const landing = await import("@/stores/home/landing-draft-store");
    const removed: string[] = [];
    landing.setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        for (const edit of patch.landingDraftEdits ?? [])
          if (edit.kind === "remove") removed.push(edit.draftId);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const draftId = landing.useLandingDraftStore.getState().createDraft(null);

    await main.service.clear({ requestId: "clear" });
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    expect(removed).toEqual([draftId]);
    landing.setLandingDraftDesktopProjectionBridge(null);
  });

  it("refuses the undo of a draft deleted before the clear", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const actions = await import("@/lib/drafts/draft-inventory-actions");
    const newChats = (
      await import("@/stores/epics/new-conversation-modal-store")
    ).useNewConversationModalStore;
    const landing = (await import("@/stores/home/landing-draft-store"))
      .useLandingDraftStore;
    newChats.getState().setContent("epic-1", doc("new agent"));
    const newChat = actions.deleteNewChatDraftRow(
      {
        epicId: "epic-1",
        draftId:
          newChats.getState().draftPatchesByEpicId["epic-1"]?.draftId ?? "",
        ownerHostId: null,
      },
      null,
    );
    const landingId = landing.getState().createDraft(null);
    const landingDraft = landing
      .getState()
      .drafts.find((draft) => draft.id === landingId);
    if (landingDraft === undefined) throw new Error("no landing draft");
    const landingRow = actions.deleteLandingDraftRow(landingDraft, null, null);
    if (!newChat.deleted || !landingRow.deleted) throw new Error("not deleted");

    await main.service.clear({ requestId: "clear" });
    expect(newChat.undo?.()).toBe(false);
    expect(landingRow.undo?.()).toBe(false);
    expect(newChats.getState().draftPatchesByEpicId).toEqual({});
    expect(landing.getState().drafts).toEqual([]);
  });

  it("empties an open composer that renders after the clear's admission and before its notice", async () => {
    const main = await launchMain();
    vi.resetModules();
    Reflect.set(globalThis, "runnerHost", { windows: { windowId: "w2" } });
    const entry = await import("../../../../preferences");
    const bridge = main.openWindow("w2");
    bridge.holdCleared = true;
    await entry.openDesktopPreferences(bridge);
    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle, EMPTY_COMPOSER_DOC } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    useComposerDraftStore.getState().setSnapshot(ADDRESS, doc("before"), null);
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const view = renderHook(
      (chatTitle: string) =>
        useChatComposerDraft({
          address: ADDRESS,
          hostId: "host-1",
          editorRef: editor.editorRef,
          editorReadyTick: 0,
          chatTitle,
          epicTitle: null,
        }),
      { initialProps: "before" },
    );

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    view.rerender("rendered in the gap");
    act(() => {
      bridge.releaseCleared();
    });
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    view.unmount();
  });

  it("clears every window's landing drafts in main, so a late projection, a late write or a reopen brings none back", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const landing = await import("@/stores/home/landing-draft-store");
    const { disk, windows } = await openWindowFile(main);
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
      activeLandingDraftId: BEFORE_CLEAR.id,
    });
    // Read before the clear, delivered after it, to a window that has not
    // taken its first projection yet.
    const late = windows.landingProjection("w2");

    await main.service.clear({ requestId: "clear" });
    landing.applyLandingDraftDesktopProjection(late);
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    // A write the window made before it heard the clear lands after it.
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: { ...BEFORE_CLEAR, id: "in-flight" },
          clearRevision: 0,
        },
      ],
    });
    expect(windows.get("w2").landingDrafts).toEqual([]);
    // So does a whole list from a window that predates the edits, after the
    // window started a draft: neither the old text nor the new draft moves.
    const after = { ...BEFORE_CLEAR, id: "after-clear", settings: null };
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: after,
          clearRevision:
            windows.landingProjection("w2").landingClearRevision ?? 0,
        },
      ],
      activeLandingDraftId: after.id,
    });
    await windows.update("w2", {
      landingDrafts: [BEFORE_CLEAR],
      activeLandingDraftId: BEFORE_CLEAR.id,
    });
    expect(windows.get("w2")).toMatchObject({
      landingDrafts: [after],
      activeLandingDraftId: after.id,
    });
    await disk.flush();

    const reopened = await openWindowFile(main);
    expect(reopened.windows.get("w2").landingDrafts).toEqual([after]);
  });

  it("brings no landing draft back after a crash before the clear's own write reached the window file", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    const { disk, windows, filePath } = await openWindowFile(main);
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    const beforeClear = await readFile(filePath, "utf8");

    await main.service.clear({ requestId: "clear" });
    const after = { ...BEFORE_CLEAR, id: "after-clear" };
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: after,
          clearRevision:
            windows.landingProjection("w2").landingClearRevision ?? 0,
        },
      ],
    });
    await disk.flush();
    expect(
      (await openWindowFile(main)).windows.get("w2").landingDrafts,
    ).toEqual([{ ...after, settings: null }]);

    // The window file as a crash right after the ledger took the clear left it.
    await writeFile(filePath, beforeClear);
    const relaunched = await openWindowFile(main);
    expect(relaunched.windows.get("w2").landingDrafts).toEqual([]);
  });

  it("brings no landing draft back from a window file that could not be read at the clear", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    const first = await openWindowFile(main);
    await first.windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    const beforeClear = await readFile(first.filePath, "utf8");
    // The next launch cannot read the file: a directory holds its name.
    await rm(first.filePath);
    await mkdir(first.filePath);
    const { disk, windows } = await openWindowFile(main);
    expect(disk.loadedAuthoritatively()).toBe(false);

    await main.service.clear({ requestId: "clear" });
    await rm(first.filePath, { recursive: true });
    await writeFile(first.filePath, beforeClear);
    await windows.update("w3", { activeRoute: "/" });
    await disk.flush();
    expect(windows.get("w2").landingDrafts).toEqual([]);
    expect(
      (await openWindowFile(main)).windows.get("w2").landingDrafts,
    ).toEqual([]);
  });

  it("adds the drafts main lets back after an unreadable ledger, and keeps what the window typed since", async () => {
    vi.useRealTimers();
    const { PerWindowState } =
      await import("../../../../../desktop/src/electron-main/windows/per-window-state");
    const { DesktopStateStore } =
      await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
    windowsDirectory = await mkdtemp(join(tmpdir(), "traycer-windows-"));
    const filePath = join(windowsDirectory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const earlier = new DesktopStateStore({ filePath, logger });
    await earlier.load();
    await new PerWindowState(earlier).update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    // The next launch cannot read the ledger yet.
    let fence: { generation: number; cutoff: number } | null = null;
    const ledgerListeners = new Set<(change: { kind: string }) => void>();
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    disk.bindClearFence({
      clearFence: () => fence,
      onChange: (listener) => {
        ledgerListeners.add(listener);
        return () => {
          ledgerListeners.delete(listener);
        };
      },
    });
    const windows = new PerWindowState(disk);
    vi.resetModules();
    const landing = await import("@/stores/home/landing-draft-store");
    landing.setLandingDraftDesktopProjectionBridge({
      update: async (patch) => {
        await windows.update("w2", patch).catch(() => undefined);
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    try {
      landing.applyLandingDraftDesktopProjection(
        windows.landingProjection("w2"),
      );
      const live = landing.useLandingDraftStore.getState().createDraft(null);
      landing.useLandingDraftStore
        .getState()
        .setDraftContent(live, doc("typed"), null);
      const delivered: DesktopPerWindowSnapshot[] = [];
      windows.on("change", ({ snapshot }) => delivered.push(snapshot));
      fence = { generation: 2, cutoff: 0 };
      for (const listener of ledgerListeners)
        listener({ kind: "ledger-ready" });
      const restore = delivered.at(-1);
      if (restore === undefined) throw new Error("main sent no restore");

      // The window types on before the restore reaches it.
      landing.useLandingDraftStore
        .getState()
        .setDraftContent(live, doc("typed more"), null);
      landing.applyLandingDraftDesktopProjection(restore);
      const state = landing.useLandingDraftStore.getState();
      expect(state.drafts.map(({ id }) => id)).toEqual([live, BEFORE_CLEAR.id]);
      expect(state.drafts[0]?.content).toEqual(doc("typed more"));
      expect(state.activeDraftId).toBe(live);
    } finally {
      landing.setLandingDraftDesktopProjectionBridge(null);
      await disk.flush().catch(() => undefined);
    }
  });

  it("puts back no landing draft from a window that takes a projection of the clear before its notice", async () => {
    const main = await launchMain();
    vi.resetModules();
    Reflect.set(globalThis, "runnerHost", { windows: { windowId: "w2" } });
    const entry = await import("../../../../preferences");
    const bridge = main.openWindow("w2");
    await entry.openDesktopPreferences(bridge);
    const landing = await import("@/stores/home/landing-draft-store");
    const { PerWindowState } =
      await import("../../../../../desktop/src/electron-main/windows/per-window-state");
    const windows = new PerWindowState(null);
    main.attachSavedLandingWindows(windows, null);
    landing.setLandingDraftDesktopProjectionBridge({
      update: async (patch) => {
        await windows.update("w2", patch);
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    landing.applyLandingDraftDesktopProjection(windows.landingProjection("w2"));
    expect(
      landing.useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toEqual([BEFORE_CLEAR.id]);

    bridge.holdCleared = true;
    await main.service.clear({ requestId: "clear" });
    landing.applyLandingDraftDesktopProjection(windows.landingProjection("w2"));
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    expect(windows.get("w2").landingDrafts).toEqual([]);

    // What the window types next survives the clear's notice.
    landing.useLandingDraftStore.getState().createDraft(null);
    bridge.releaseCleared();
    await vi.advanceTimersByTimeAsync(0);
    expect(landing.useLandingDraftStore.getState().drafts).toHaveLength(1);
    landing.setLandingDraftDesktopProjectionBridge(null);
  });

  it("empties every window's card answers, offered sends, moves and box notices", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    await readAccountBoxes(sibling, ACCOUNT_A);
    const bots = sibling.bots.useBotDraftsStore.getState();
    const answer = {
      chosen: [],
      typed: "card answer",
      sent: null,
      unsureSince: null,
      heldForSettlement: null,
    };
    for (const card of ["card-1", "card-2", "card-3"])
      bots.setAnswer(BOT, card, answer);
    const move = () => ({ block: "moved answer", notice: "moved" });
    // One move the box takes into its draft, one still waiting for a box.
    bots.moveAnswers(BOT, ANCHOR, ["card-1"], move);
    bots.moveAnswers(BOT, "anchor-2", ["card-2"], move);
    const taken =
      sibling.bots.useBotDraftsStore.getState().boxCarries[BOT]?.[ANCHOR];
    bots.typeThreadBox(BOT, ANCHOR, {
      text: "holds a move",
      content: null,
      held: (taken ?? []).map(({ id }) => id),
    });
    bots.offerUnsent(BOT, ANCHOR, {
      text: "failed send",
      wire: "failed send",
      supersedes: null,
      content: doc("failed send"),
      held: [],
      replyTo: null,
    });
    // A send that fails after the clear offers back with what it had then.
    const { result: actions } = renderHook(() =>
      sibling.bots.useBotDraftActions(),
    );
    const beforeClear = actions.current;
    const before = sibling.bots.useBotDraftsStore.getState();
    expect([
      before.answers,
      before.unsentBoxes,
      before.boxCarries,
      before.draftMoves,
      before.boxNotices,
    ]).not.toContainEqual({});

    await main.service.clear({ requestId: "clear" });
    beforeClear.offerUnsent(BOT, ANCHOR, {
      text: "failed send",
      wire: "failed send",
      supersedes: null,
      content: doc("failed send"),
      held: [],
      replyTo: null,
    });
    const after = sibling.bots.useBotDraftsStore.getState();
    expect({
      answers: after.answers,
      threadBoxes: after.threadBoxes,
      unsentBoxes: after.unsentBoxes,
      boxCarries: after.boxCarries,
      draftMoves: after.draftMoves,
      boxNotices: after.boxNotices,
    }).toEqual({
      answers: {},
      threadBoxes: {},
      unsentBoxes: {},
      boxCarries: {},
      draftMoves: {},
      boxNotices: {},
    });
  });

  it("stores again an image a bot box held before the clear, pasted again with the same bytes into the box still open", async () => {
    const pasted = new TextEncoder().encode("pasted into the bot box");
    const b64content = btoa(String.fromCharCode(...pasted));
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", pasted)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const inline = (text: string): JsonContent => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            { type: "imageAttachment", attrs: { b64content } },
          ],
        },
      ],
    });
    const typeInline = async (
      draftWindow: DraftWindow,
      text: string,
    ): Promise<void> => {
      draftWindow.bots.useBotDraftsStore
        .getState()
        .typeThreadBox(BOT, ANCHOR, { text, content: inline(text), held: [] });
      await vi.advanceTimersByTimeAsync(
        draftWindow.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
      );
    };
    const main = await launchMain();
    const images = await realDraftImagesMain(main.directory, main.service);
    const open = await openDraftWindowWithImages(main, "w2", images);
    await readAccountBoxes(open, ACCOUNT_A);
    await typeInline(open, "before the clear");
    await vi.waitFor(async () => {
      expect((await images.store.get(hash)).bytes).not.toBeNull();
    });

    // Another window's Clear: this one only hears of it.
    await main.service.clear({ requestId: "clear" });
    await images.store.clearCompleted();
    expect((await images.store.get(hash)).bytes).toBeNull();
    await typeInline(open, "after the clear");
    await vi.waitFor(async () => {
      expect((await images.store.get(hash)).bytes).not.toBeNull();
    });
    await main.flush();
    images.store.dispose();

    await main.quit();
    window.localStorage.clear();
    const next = await launchMain();
    const reopened = await realDraftImagesMain(next.directory, next.service);
    const record = await readFile(
      join(next.directory, "bot-box-drafts-by-account.json"),
      "utf8",
    );
    expect(record).toContain(hash);
    expect(record).toContain("after the clear");
    expect((await reopened.store.get(hash)).bytes).toEqual(Buffer.from(pasted));
    const shown = await openDraftWindowWithImages(next, "w1", reopened);
    await readAccountBoxes(shown, ACCOUNT_A);
    await vi.waitFor(() => {
      expect(shown.bots.useBotDraftsStore.getState().boxesReading).toEqual({});
    });
    expect(
      shown.bots.useBotDraftsStore.getState().threadBoxes[BOT]?.[ANCHOR]
        ?.content,
    ).toEqual(inline("after the clear"));
    reopened.store.dispose();
  });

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

  it("refuses a queued bot draft from before the clear when the notice arrives after a newer record", async () => {
    const { main, writer } = await typedBeforeALateClear(false, "waiting");
    await vi.advanceTimersByTimeAsync(
      writer.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await main.flush();

    const reopened = await relaunchAfterChromiumLoss(
      main,
      "late-clear-reopened",
    );
    const boxes = await readAccountBoxes(reopened.window, ACCOUNT_A);
    expect(boxes[BOT]?.after?.text).toBe("after Clear");
    expect(boxes[BOT]?.[ANCHOR]).toBeUndefined();
  });

  it("main refuses a bot storage timer carrying the revision it queued under", async () => {
    const main = await launchMain();
    vi.resetModules();
    const { preferenceStorage, openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    await openDesktopPreferences(main.bridge);
    const storage = await import("@/lib/bots/bot-box-draft-storage");
    const before = preferenceStorage.editClearRevision();
    const name = `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`;
    const persist = storage.createBotBoxDraftStorage({
      textRead: () => undefined,
      boxRead: () => false,
    });
    storage.botBoxDraftsRead({
      name,
      version: 1,
      threadBoxes: {},
      changedDuringRead: false,
    });
    persist.setItem(name, {
      version: 1,
      state: {
        threadBoxes: {
          [BOT]: {
            [ANCHOR]: {
              text: "queued before Clear",
              content: null,
              seedId: 0,
              replyTo: null,
            },
          },
        },
      },
    });
    const setItem = vi.spyOn(main.bridge, "setItem");

    const { revision } = await main.service.clear({
      requestId: "clear-adapter-timer",
    });
    expect(preferenceStorage.editClearRevision()).toBe(revision);
    expect(revision).toBeGreaterThan(before);
    await vi.advanceTimersByTimeAsync(storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS);
    const request = setItem.mock.calls.find(
      ([request]) => request.id.key === BOT_BOX_DRAFTS_ROUTE_KEY,
    );
    await main.flush();

    const reopened = await relaunchAfterChromiumLoss(
      main,
      "after-adapter-timer",
    );
    const boxes = await readAccountBoxes(reopened.window, ACCOUNT_A);
    expect(boxes[BOT]?.[ANCHOR]).toBeUndefined();
    expect(request?.[0].clearRevision).toBe(before);
  });

  it.each(["refused-before-notice", "refused-after-notice"] as const)(
    "reads back only the post-Clear bot drafts when main's refusal of a stale timer is %s",
    async (timer) => {
      const { writer } = await typedBeforeALateClear(false, timer);
      const store = writer.bots.useBotDraftsStore;
      await vi.waitFor(() => {
        expect(store.getState().threadBoxes[BOT]?.after?.text).toBe(
          "after Clear",
        );
        expect(store.getState().threadBoxes[BOT]?.[ANCHOR]).toBeUndefined();
      });
    },
  );

  it("keeps showing the post-Clear bot box already hydrated before the Clear notice", async () => {
    const { writer } = await typedBeforeALateClear(true, "waiting");
    const store = writer.bots.useBotDraftsStore;
    await vi.waitFor(() => {
      expect(store.getState().threadBoxes[BOT]?.[ANCHOR]).toBeUndefined();
      expect(store.getState().threadBoxes[BOT]?.after?.text).toBe(
        "after Clear",
      );
    });
  });

  it("empties a window's bot boxes on a late clear notice, though a newer record reached it first", async () => {
    const { writer } = await typedBeforeALateClear(false, "waiting");

    expect(
      writer.bots.useBotDraftsStore.getState().threadBoxes[BOT]?.[ANCHOR],
    ).toBeUndefined();
  });

  it("empties every window's bot boxes, and a window's next keystroke brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    await readAccountBoxes(sibling, ACCOUNT_A);
    await typeInBoxAt(sibling, ANCHOR, "sibling box");
    await typeInBoxAt(sibling, "anchor-2", "sibling's other box");
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(sibling.bots.useBotDraftsStore.getState().threadBoxes).toEqual({});
    await typeInBoxAt(sibling, ANCHOR, "typed after the clear");
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const boxes = await readAccountBoxes(next.window, ACCOUNT_A);
    expect(Object.keys(boxes[BOT] ?? {})).toEqual([ANCHOR]);
    expect(boxes[BOT]?.[ANCHOR]?.text).toBe("typed after the clear");
  });
});
