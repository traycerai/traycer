/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type {
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { DesktopStateTestBridge } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { WORKTREE_INTENT_STAGING_CAP } from "@/stores/worktree/worktree-intent-staging-persisted";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import * as shared from "./main-owns-retirement.fixture";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";

const ACCOUNT = shared.ACCOUNT_A.id;
const LANDING = shared.MOUNTED_STAGING_SLOT;

function landingDraft(
  draftId: string,
): Extract<WorktreeStagingKey, { surface: "landing" }> {
  return { surface: "landing", hostId: LANDING.hostId, draftId };
}

const SIBLING = landingDraft("sibling-draft");
const NEW_CONVERSATION: WorktreeStagingKey = {
  surface: "new-conversation",
  hostId: LANDING.hostId,
  epicId: "staging-epic",
  parentId: null,
};
const DISPATCH_SLOT = {
  surface: "owner",
  hostId: "staging-host",
  epicId: "staging-epic",
  ownerKind: "chat",
  ownerId: "staging-chat",
} as const satisfies WorktreeStagingKey;

type StagingSendFrame = Extract<ChatSubscribeClientFrame, { kind: "send" }>;

interface StagingSend {
  readonly trySend: () => StagingSendFrame | null;
  readonly clickSend: () => StagingSendFrame | null;
  readonly reject: (actionId: string) => void;
  readonly release: (actionId: string) => void;
  readonly dispose: () => void;
}

interface StagingWindow {
  readonly opened: shared.OpenedWindow;
  readonly bridge: DesktopStateTestBridge;
}

function local(workspacePath: string): WorktreeFolderIntent {
  return {
    kind: "local",
    workspacePath,
    repoIdentifier: null,
    isPrimary: true,
  };
}

type WorktreeEntry = Extract<WorktreeFolderIntent, { kind: "worktree" }>;

function worktree(workspacePath: string, isPrimary: boolean): WorktreeEntry {
  return {
    kind: "worktree",
    workspacePath,
    repoIdentifier: null,
    isPrimary,
    branch: {
      type: "new",
      name: `${workspacePath.slice(1)}-branch`,
      source: "main",
      carryUncommittedChanges: false,
    },
    scripts: null,
  };
}

function stage(
  window: StagingWindow,
  key: WorktreeStagingKey,
  workspacePath: string,
): void {
  window.opened.staging.useWorktreeIntentStagingStore
    .getState()
    .stageEntry(key, local(workspacePath));
}

function shown(window: StagingWindow, key: WorktreeStagingKey): string {
  return JSON.stringify(
    window.opened.staging.readStagedWorktreeIntent(key) ?? null,
  );
}

function onDisk(pair: shared.Pair): Promise<string> {
  return shared.stagedOnDisk(pair.main, ACCOUNT);
}

const opened: StagingWindow[] = [];

/**
 * A window on `pair`'s main process, bound to A's staging record. `prepare`
 * runs on its bridge before the window opens.
 */
async function openOnMain(
  pair: shared.Pair,
  windowId: string,
  prepare: (bridge: DesktopStateTestBridge) => void,
): Promise<StagingWindow> {
  const bridge = pair.main.openWindow(windowId);
  prepare(bridge);
  const window = {
    opened: await shared.openWindow(pair.host, bridge, pair.bus.api()),
    bridge,
  };
  opened.push(window);
  return window;
}

const ready = (): void => undefined;

/** Main's surface pins on disk, every account's. */
async function pinsOnDisk(pair: shared.Pair): Promise<string> {
  await pair.main.flush();
  const names = await readdir(pair.main.directory);
  const files = names.filter((name) =>
    name.startsWith("surface-host-selection."),
  );
  const texts = await Promise.all(
    files.map((name) => readFile(join(pair.main.directory, name), "utf8")),
  );
  return texts.join("\n");
}

async function bootOnAAlone(): Promise<shared.Pair> {
  const pair = await shared.bootOnA();
  pair.first.unmount();
  pair.second.unmount();
  return pair;
}

/** Hold this window's writes on their way to main until `release`. */
function holdSends(bridge: DesktopStateTestBridge): { release(): void } {
  const gate = Promise.withResolvers<void>();
  const send = bridge.setItem.bind(bridge);
  bridge.setItem = (request) => gate.promise.then(() => send(request));
  return {
    release: () => {
      bridge.setItem = send;
      gate.resolve();
    },
  };
}

/** Hold the record changes main pushes to this window until `release`. */
function holdNotices(bridge: DesktopStateTestBridge): { release(): void } {
  const queued: Array<() => void> = [];
  const receive = bridge.receive.bind(bridge);
  bridge.receive = (change) => {
    queued.push(() => receive(change));
  };
  return {
    release: () => {
      bridge.receive = receive;
      for (const deliver of queued.splice(0)) deliver();
    },
  };
}

function releaseHeldLoad(bridge: DesktopStateTestBridge): void {
  const load = bridge.heldLoads.at(0);
  if (load === undefined) throw new Error("no held account load");
  bridge.releaseLoad(load.requestId);
}

function slotsOf(text: string): readonly string[] {
  const record: unknown = JSON.parse(text);
  if (!isFieldRecord(record) || !isFieldRecord(record.state)) return [];
  const { intentByKey } = record.state;
  return isFieldRecord(intentByKey) ? Object.keys(intentByKey).sort() : [];
}

async function mountStagingComposer(
  chatId: string,
  onSubmitMessage: (input: ChatComposerSubmitInput) => boolean,
): Promise<{ click(): void; unmount(): void }> {
  const [
    { ComposerSendButton },
    { useChatComposerSubmit },
    { createComposerPickerStore },
    { createComposerToolbarStore },
    { createFakeComposerPromptEditorHandle },
  ] = await Promise.all([
    import("@/components/home/composer/composer-send-button"),
    import("@/components/chat/composer/use-chat-composer-submit"),
    import("@/components/chat/composer/picker/composer-picker-store"),
    import("@/stores/composer/composer-toolbar-store"),
    import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures"),
  ]);
  const { epicId, hostId } = DISPATCH_SLOT;
  const { editorRef } = createFakeComposerPromptEditorHandle({
    ready: true,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Use this worktree" }],
        },
      ],
    },
    selection: null,
    isEmpty: false,
    onFocus: null,
    onClear: null,
  });
  const pickerStore = createComposerPickerStore();
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: chatId,
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "codex", modelSlug: "first", profileId: null },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId,
  });
  function StagingComposer() {
    const { submitDraft } = useChatComposerSubmit({
      taskId: epicId,
      draftAddress: { epicId, chatId },
      editorRef,
      pickerStore,
      toolbarStore,
      activeTurnStatus: null,
      steerCapable: false,
      steerEnabled: true,
      steerProtocolSupported: true,
      getActiveTurnForSteer: () => null,
      hasPendingApprovals: false,
      sendDisabled: false,
      sendDisabledHint: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage,
      onSideChat: null,
      targetHostId: hostId,
      queueEditTargetId: null,
      getDraftBlobBridgeSupported: () => false,
    });
    return createElement(ComposerSendButton, {
      canSubmit: true,
      attachmentPending: false,
      onSubmit: () => submitDraft("enter"),
      activeTurnStatus: null,
      stopDisabled: false,
      onStopTurn: null,
      disabledHint: null,
    });
  }
  const view = render(createElement(StagingComposer));
  return {
    click: () => {
      fireEvent.click(view.getByRole("button", { name: "Send" }));
    },
    unmount: view.unmount,
  };
}

/**
 * A chat on the window opened last, sending through its staging store.
 * `withComposer` mounts the real Send button.
 */
async function openStagingSend(
  chatId: string,
  withComposer: boolean,
): Promise<StagingSend> {
  const { createChatSessionStore } =
    await import("@/stores/chats/chat-session-store");
  const { CHAT_STORE_TEST_ENVIRONMENT } =
    await import("@/stores/chats/test-support/chat-store-test-environment");
  const { IMMEDIATE_STREAM_FLUSH_COORDINATOR } =
    await import("@/stores/chats/stream-flush-coordinator");
  const frames: ChatSubscribeClientFrame[] = [];
  const stream: { callbacks: ChatStreamCallbacks | null } = { callbacks: null };
  const { hostId, epicId } = DISPATCH_SLOT;
  const handle = createChatSessionStore({
    hostId,
    epicId,
    chatId,
    userId: ACCOUNT,
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamClientFactory: (_epicId, _chatId, callbacks) => {
      stream.callbacks = callbacks;
      return {
        sendAction: (frame) => frames.push(frame),
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        close: () => undefined,
      };
    },
  });
  const { callbacks } = stream;
  if (callbacks === null) throw new Error("missing chat stream");
  callbacks.onConnectionStatus("open", null, null, null);
  handle.store.setState({
    access: { role: "owner", ownerUserId: ACCOUNT, canAct: true },
  });
  const dispatch = (input: ChatComposerSubmitInput): boolean =>
    handle.store.getState().sendMessage({
      content: input.content,
      sender: { type: "user", userId: ACCOUNT },
      settings: input.settings,
      attachments: input.attachments,
      deliveryPolicy: input.deliveryPolicy,
      restore: input.restore,
    }) !== null;
  const composer = withComposer
    ? await mountStagingComposer(chatId, dispatch)
    : null;
  const captureFrame = (submit: () => void): StagingSendFrame | null => {
    const priorFrameCount = frames.length;
    submit();
    if (frames.length === priorFrameCount) return null;
    const frame = frames.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a chat send");
    return frame;
  };
  return {
    clickSend: () => {
      if (composer === null) throw new Error("the composer is not mounted");
      return captureFrame(() => composer.click());
    },
    trySend: () =>
      captureFrame(() => {
        const content = { type: "doc", content: [] };
        dispatch({
          content,
          contentText: "",
          settings: {
            harnessId: "codex",
            model: "first",
            reasoningEffort: null,
            serviceTier: null,
            profileId: null,
            permissionMode: "supervised",
            agentMode: "regular",
            ultracode: false,
          },
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content, browserAnnotations: [] },
          restartConfirmed: false,
        });
      }),
    reject: (clientActionId) =>
      callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId,
        chatId,
        clientActionId,
        action: "send",
        status: "rejected",
        reason: "git worktree add failed",
        code: "WORKTREE_CREATE_FAILED",
        backgroundStopTaskIds: [],
        token: null,
      }),
    release: (clientActionId) =>
      handle.store.getState().stateFailedSendRestoration(clientActionId),
    dispose: () => {
      composer?.unmount();
      handle.dispose();
    },
  };
}

interface SharedStagedDraft {
  readonly pair: shared.Pair;
  readonly windows: PerWindowState;
  readonly pinned: StagingWindow;
  readonly following: StagingWindow;
  readonly slot: Extract<WorktreeStagingKey, { surface: "landing" }>;
  readonly pinKey: string;
  readonly storedPinKey: string;
  /** The following window lets go of the slot; returns what it narrated. */
  readonly release: (nextHostId: string) => string[];
}

describe("worktree staging across windows on main's record", () => {
  shared.setupMainRetirementSuite();

  async function closeWindows(): Promise<void> {
    for (const window of opened.splice(0)) window.opened.unmount();
    await Promise.resolve();
  }

  /**
   * A landing draft open in two windows, the pinned one's pick on the
   * draft's slot, and its composer pinned to that slot's host.
   */
  async function shareStagedDraft(
    namedHostId: string | undefined,
  ): Promise<SharedStagedDraft> {
    const pair = await bootOnAAlone();
    const pinned = await openOnMain(pair, "staging-pinned", ready);
    const following = await openOnMain(pair, "staging-following", ready);
    const windows = new PerWindowState(null);
    pair.main.attachSavedLandingWindows(windows, null);
    const slot = landingDraft("shared-draft");
    const pinKey = pinned.opened.surface.surfaceHostKey(
      "composer",
      "staging-pinned",
    );
    // As the record's JSON spells it.
    const storedPinKey = JSON.stringify(pinKey).slice(1, -1);
    for (const windowId of ["staging-pinned", "staging-following"]) {
      await windows.update(windowId, {
        landingDraftEdits: [
          {
            kind: "create",
            clearRevision: 0,
            draft: {
              id: "shared-draft",
              content: { type: "doc" },
              selection: null,
              lastTouchedAt: 0,
              settings: null,
              workspace: null,
              closed: false,
              ...(windowId === "staging-pinned" && namedHostId !== undefined
                ? { namedHostId }
                : {}),
            },
          },
        ],
      });
    }
    pinned.opened.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection(pinKey, slot.hostId);
    stage(pinned, slot, "/pinned-pick");
    await vi.waitFor(async () => {
      expect(await pinsOnDisk(pair)).toContain(storedPinKey);
      expect(await onDisk(pair)).toContain("/pinned-pick");
      expect(shown(following, slot)).toContain("/pinned-pick");
    });
    const narrated: string[] = [];
    return {
      pair,
      windows,
      pinned,
      following,
      slot,
      pinKey,
      storedPinKey,
      release: (nextHostId) => {
        following.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .releaseRepointedLandingDraft(slot, nextHostId, () =>
            narrated.push("following"),
          );
        return narrated;
      },
    };
  }

  async function expectReleased(draft: SharedStagedDraft): Promise<void> {
    const narrated = draft.release("following-host");
    await vi.waitFor(() => {
      expect(narrated).toEqual(["following"]);
    });
    expect(await onDisk(draft.pair)).not.toContain("/pinned-pick");
    await vi.waitFor(() => {
      expect(shown(draft.pinned, draft.slot)).toBe("null");
    });
  }

  it(
    "keeps the pick a pinned window shows when a window following the app-wide host lets go of the same draft's slot",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const narrated = draft.release("following-host");
        await vi.waitFor(() => {
          expect(shown(draft.following, draft.slot)).toContain("/pinned-pick");
        });
        expect(await onDisk(draft.pair)).toContain("/pinned-pick");
        expect(shown(draft.pinned, draft.slot)).toContain("/pinned-pick");
        expect(narrated).toEqual([]);

        // Once no other window shows that draft on that host, it clears.
        draft.pinned.opened.surface.useSurfaceHostSelectionStore
          .getState()
          .setSelection(draft.pinKey, null);
        await vi.waitFor(async () => {
          expect(await pinsOnDisk(draft.pair)).not.toContain(
            draft.storedPinKey,
          );
        });
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window's draft names another host, whatever that window's pin",
    async () => {
      try {
        await expectReleased(await shareStagedDraft("host-named-elsewhere"));
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "revisits a retained slot on the next repoint after the pinned window closed its draft",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const firstRepoint = draft.release("middle-host");
        await vi.waitFor(() =>
          expect(shown(draft.following, draft.slot)).toContain("/pinned-pick"),
        );
        expect(firstRepoint).toEqual([]);
        await draft.windows.update("staging-pinned", {
          landingDraftEdits: [
            {
              kind: "set",
              draftId: "shared-draft",
              ownershipEpoch: null,
              clearRevision: 0,
              fields: { closed: true },
            },
          ],
        });
        const oldHost = draft.slot.hostId;
        if (oldHost === null) throw new Error("the slot names its host");
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 1,
          preferredHostId: oldHost,
          targetHostId: oldHost,
          effectiveHostId: oldHost,
          servingPeer: null,
          noPeerPresentation: null,
          awaitedHostIds: [],
          leases: [],
        });
        await draft.pair.main.service.flush();
        expect(await onDisk(draft.pair)).toContain("/pinned-pick");
        const receive = draft.following.bridge.receive.bind(
          draft.following.bridge,
        );
        const inTransit = vi
          .spyOn(draft.following.bridge, "receive")
          .mockImplementation((change) => {
            if (
              change.kind !== "record" ||
              change.id.key !== "traycer-gui-app:worktree-intent-staging"
            )
              receive(change);
          });
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 2,
          preferredHostId: "following-host",
          targetHostId: "following-host",
          effectiveHostId: "following-host",
          servingPeer: null,
          noPeerPresentation: null,
          awaitedHostIds: [],
          leases: [],
        });
        await vi.waitFor(async () =>
          expect(await onDisk(draft.pair)).not.toContain("/pinned-pick"),
        );
        inTransit.mockRestore();
        expect(shown(draft.following, draft.slot)).toContain("/pinned-pick");
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window has closed, though its draft is saved",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        draft.pair.main.closeWindow("staging-pinned");
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "lets go of the pick when the other window's pin is on a host whose lease is dead",
    async () => {
      try {
        const draft = await shareStagedDraft(undefined);
        const pinnedHost = draft.slot.hostId;
        if (pinnedHost === null) throw new Error("the slot names its host");
        draft.pair.main.setLandingSelection({
          contractVersion: 1,
          revision: 1,
          preferredHostId: "host-following",
          targetHostId: "host-following",
          effectiveHostId: "host-following",
          servingPeer: null,
          noPeerPresentation: null,
          awaitedHostIds: [],
          leases: [
            { hostId: "host-following", status: "ready", dead: null },
            {
              hostId: pinnedHost,
              status: "dead",
              dead: { reason: "offline" },
            },
          ],
        });
        await expectReleased(draft);
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "shows and sends a pick still on its way to main while a sibling's record arrives, and a reopen holds both",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "staging-w2", ready);
      const first = await openOnMain(pair, "staging-w1", ready);
      const chat = await openStagingSend(DISPATCH_SLOT.ownerId, true);
      try {
        const transit = holdSends(first.bridge);
        stage(first, LANDING, "/w1-landing");
        stage(first, DISPATCH_SLOT, "/w1-chat");
        stage(second, SIBLING, "/w2-pick");
        // Main applied the sibling's write ahead of this window's.
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/w2-pick");
        });
        expect(shown(first, LANDING)).toContain("/w1-landing");
        const sent = chat.clickSend();
        expect(JSON.stringify(sent?.worktreeIntent)).toContain("/w1-chat");

        transit.release();
        await vi.waitFor(async () => {
          const disk = await onDisk(pair);
          expect(disk).toContain("/w1-landing");
          expect(disk).toContain("/w2-pick");
          expect(disk).not.toContain("/w1-chat");
        });
        await vi.waitFor(() => {
          for (const window of [first, second]) {
            expect(shown(window, LANDING)).toContain("/w1-landing");
            expect(shown(window, SIBLING)).toContain("/w2-pick");
            expect(shown(window, DISPATCH_SLOT)).toBe("null");
          }
        });
        const reopened = await openOnMain(pair, "staging-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, LANDING)).toContain("/w1-landing");
        });
        expect(shown(reopened, SIBLING)).toContain("/w2-pick");
        expect(shown(reopened, DISPATCH_SLOT)).toBe("null");
      } finally {
        chat.dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "settles a hand-back main refused, so a later release leaves the sibling's pick",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "hand-back-w2", ready);
      const first = await openOnMain(pair, "hand-back-w1", ready);
      const chat = await openStagingSend(DISPATCH_SLOT.ownerId, false);
      const handedBack: WorktreeIntent = { entries: [local("/handed-back")] };
      const siblings: WorktreeIntent = { entries: [local("/sibling-pick")] };
      try {
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(DISPATCH_SLOT, handedBack);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/handed-back");
        });
        const sent = chat.trySend();
        if (sent === null) throw new Error("expected the chat to send");
        expect(sent.worktreeIntent).toEqual(handedBack);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).not.toContain("/handed-back");
          expect(shown(second, DISPATCH_SLOT)).toBe("null");
        });

        const notices = holdNotices(first.bridge);
        second.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(DISPATCH_SLOT, siblings);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/sibling-pick");
        });
        const before =
          first.opened.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT);
        chat.reject(sent.clientActionId);
        // The hand-back shows at once, and main's refusal moves the slot on.
        await vi.waitFor(() => {
          expect(
            first.opened.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT),
          ).toBeGreaterThanOrEqual(before + 2);
        });
        notices.release();
        chat.release(sent.clientActionId);

        await vi.waitFor(() => {
          expect(
            first.opened.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
          ).toEqual(siblings);
        });
        const disk = await onDisk(pair);
        expect(disk).toContain("/sibling-pick");
        expect(disk).not.toContain("/handed-back");
        const reopened = await openOnMain(pair, "hand-back-reopen", ready);
        await vi.waitFor(() => {
          expect(
            reopened.opened.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
          ).toEqual(siblings);
        });
      } finally {
        chat.dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a pick made before the account's records arrive, and a reopen shows it",
    async () => {
      const pair = await bootOnAAlone();
      const early = await openOnMain(pair, "before-install", (bridge) => {
        bridge.holdNextLoad = true;
      });
      try {
        await early.bridge.waitForHeldLoadCount(1);
        stage(early, LANDING, "/before-install");
        expect(shown(early, LANDING)).toContain("/before-install");
        releaseHeldLoad(early.bridge);
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/before-install");
        });
        expect(shown(early, LANDING)).toContain("/before-install");
        const reopened = await openOnMain(pair, "after-install", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, LANDING)).toContain("/before-install");
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "drops a pick made before the records arrive when the window signs out first",
    async () => {
      const pair = await bootOnAAlone();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const early = await openOnMain(pair, "held-sign-out", (bridge) => {
        bridge.holdNextLoad = true;
      });
      try {
        await early.bridge.waitForHeldLoadCount(1);
        stage(early, LANDING, "/held-at-sign-out");
        pair.file.gate.open = false;
        await early.opened.service.signOut();
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        releaseHeldLoad(early.bridge);
        await shared.signInAs(early.opened, pair.host, "account-a2-token");
        await vi.waitFor(() => {
          expect(shared.windowFace(early.opened).userId).toBe(ACCOUNT);
        });
        expect(shown(early, LANDING)).toBe("null");
        expect(await onDisk(pair)).not.toContain("/held-at-sign-out");
        const reopened = await openOnMain(pair, "held-sign-out-reopen", ready);
        expect(shown(reopened, LANDING)).toBe("null");
      } finally {
        dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "narrates a release of a pick a signed-out window keeps on this device",
    async () => {
      const pair = await bootOnAAlone();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const window = await openOnMain(pair, "signed-out-release", ready);
      try {
        await window.opened.service.signOut();
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        stage(window, LANDING, "/signed-out-pick");
        expect(shown(window, LANDING)).toContain("/signed-out-pick");
        const narrated: string[] = [];
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .releaseRepointedLandingDraft(LANDING, "host-next", () =>
            narrated.push("released"),
          );
        await vi.waitFor(() => {
          expect(narrated).toEqual(["released"]);
        });
        expect(shown(window, LANDING)).toBe("null");
      } finally {
        dispose();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "saves a pick made while B's records are on their way into B's record only",
    async () => {
      const pair = await bootOnAAlone();
      const window = await openOnMain(pair, "gap-edit", ready);
      try {
        stage(window, SIBLING, "/a-settled");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/a-settled");
        });
        window.bridge.holdNextLoad = true;
        await shared.signInAs(window.opened, pair.host, "account-b-token");
        await window.bridge.waitForHeldLoadCount(1);
        stage(window, LANDING, "/gap-for-b");
        releaseHeldLoad(window.bridge);
        await vi.waitFor(async () => {
          expect(
            await shared.stagedOnDisk(pair.main, shared.ACCOUNT_B.id),
          ).toContain("/gap-for-b");
        });
        expect(await onDisk(pair)).not.toContain("/gap-for-b");
        expect(shown(window, SIBLING)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a transient pick through a sibling's write and drops it on a switch to B",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "transient-w2", ready);
      const first = await openOnMain(pair, "transient-w1", ready);
      try {
        stage(first, NEW_CONVERSATION, "/transient-a");
        stage(second, SIBLING, "/sibling-write");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toContain("/sibling-write");
        });
        expect(shown(first, NEW_CONVERSATION)).toContain("/transient-a");
        expect(await onDisk(pair)).not.toContain("/transient-a");

        await shared.signInAs(first.opened, pair.host, "account-b-token");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toBe("null");
        });
        expect(shown(first, NEW_CONVERSATION)).toBe("null");
        await shared.signInAs(first.opened, pair.host, "account-a2-token");
        await vi.waitFor(() => {
          expect(shown(first, SIBLING)).toContain("/sibling-write");
        });
        expect(shown(first, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "moves a pick out of the record into a transient slot: the record drops it and the window keeps it",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "move-out-w2", ready);
      const first = await openOnMain(pair, "move-out-w1", ready);
      try {
        stage(first, LANDING, "/moved-out");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/moved-out");
        });
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .migrateKeyForAllHosts(LANDING, NEW_CONVERSATION);
        expect(shown(first, NEW_CONVERSATION)).toContain("/moved-out");
        expect(shown(first, LANDING)).toBe("null");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).not.toContain("/moved-out");
          expect(shown(second, LANDING)).toBe("null");
        });
        expect(shown(first, NEW_CONVERSATION)).toContain("/moved-out");
        expect(shown(second, NEW_CONVERSATION)).toBe("null");
        const reopened = await openOnMain(pair, "move-out-reopen", ready);
        expect(shown(reopened, LANDING)).toBe("null");
        expect(shown(reopened, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "moves a transient pick into the record: the record gains it and a reopen shows it",
    async () => {
      const pair = await bootOnAAlone();
      const window = await openOnMain(pair, "move-in", ready);
      const destination = landingDraft("moved-in");
      try {
        stage(window, NEW_CONVERSATION, "/moved-in");
        window.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .migrateKeyForAllHosts(NEW_CONVERSATION, destination);
        expect(shown(window, destination)).toContain("/moved-in");
        expect(shown(window, NEW_CONVERSATION)).toBe("null");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/moved-in");
        });
        expect(shown(window, destination)).toContain("/moved-in");
        const reopened = await openOnMain(pair, "move-in-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, destination)).toContain("/moved-in");
        });
        expect(shown(reopened, NEW_CONVERSATION)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "brings no cleared pick back when a window that heard Clear stages its next pick",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "clear-w2", ready);
      const first = await openOnMain(pair, "clear-w1", ready);
      try {
        stage(first, LANDING, "/before-clear");
        await vi.waitFor(() => {
          expect(shown(second, LANDING)).toContain("/before-clear");
        });
        await pair.main.service.clear({ requestId: "clear-staging" });
        await vi.waitFor(() => {
          expect(shown(first, LANDING)).toBe("null");
          expect(shown(second, LANDING)).toBe("null");
        });
        stage(second, SIBLING, "/after-clear");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("/after-clear");
        });
        expect(await onDisk(pair)).not.toContain("/before-clear");
        const reopened = await openOnMain(pair, "clear-reopen", ready);
        await vi.waitFor(() => {
          expect(shown(reopened, SIBLING)).toContain("/after-clear");
        });
        expect(shown(reopened, LANDING)).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "applies the proven Clear before a suspended window can load the next account admission",
    async () => {
      const pair = await bootOnAAlone();
      await openOnMain(pair, "clear-initiator", ready);
      const resumed = await openOnMain(pair, "clear-suspended", ready);
      const preferences = await import("@/lib/persist/preference-storage");
      let applied = 0;
      const stop = preferences.subscribeDraftsClear((revision) => {
        applied = revision;
      });
      try {
        stage(resumed, LANDING, "/pre-clear-pick");
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/pre-clear-pick"),
        );
        resumed.bridge.holdCleared = true;
        const load = resumed.bridge.loadAccount.bind(resumed.bridge);
        const loaded = Promise.withResolvers<number>();
        vi.spyOn(resumed.bridge, "loadAccount").mockImplementation(
          async (request) => {
            const appliedAtRequest = applied;
            const result = await load(request);
            if (result.kind === "loaded") loaded.resolve(appliedAtRequest);
            return result;
          },
        );

        // Main's admission reaches this window while its Clear event is queued.
        const { revision } = await pair.main.service.clear({
          requestId: "clear-suspended",
        });
        expect(await loaded.promise).toBe(revision);
        expect(shown(resumed, LANDING)).toBe("null");
        stage(resumed, SIBLING, "/post-clear-pick");
        resumed.bridge.releaseCleared();
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/post-clear-pick"),
        );
        expect(await onDisk(pair)).not.toContain("/pre-clear-pick");
        expect(preferences.appliedClearCount()).toBe(1);
      } finally {
        stop();
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each(["draft close", "window detach"])(
    "releases live staging when the last sibling placement leaves through %s",
    async (placementChange) => {
      const pair = await bootOnAAlone();
      const window = await openOnMain(pair, "ending-draft", ready);
      pair.main.openWindow("retained-copy");
      const windows = new PerWindowState(null);
      pair.main.attachSavedLandingWindows(windows, null);
      const draftId = "finished";
      try {
        for (const windowId of ["ending-draft", "retained-copy"]) {
          await windows.update(windowId, {
            landingDraftEdits: [
              {
                kind: "create",
                clearRevision: 0,
                draft: {
                  id: draftId,
                  namedHostId: LANDING.hostId,
                  content: { type: "doc" },
                  selection: null,
                  lastTouchedAt: 0,
                  settings: null,
                  workspace: null,
                  closed: false,
                },
              },
            ],
          });
        }
        stage(window, landingDraft(draftId), "/ending-pick");
        stage(window, SIBLING, "/unrelated-pick");
        await vi.waitFor(async () =>
          expect(await onDisk(pair)).toContain("/ending-pick"),
        );

        await windows.update("ending-draft", {
          landingDraftEdits: [
            { kind: "remove", draftId, ownershipEpoch: null },
          ],
        });
        expect(await onDisk(pair)).toContain("/ending-pick");
        if (placementChange === "draft close") {
          await windows.update("retained-copy", {
            landingDraftEdits: [
              {
                kind: "set",
                draftId,
                ownershipEpoch: null,
                clearRevision: 0,
                fields: { closed: true },
              },
            ],
          });
        } else {
          pair.main.closeWindow("retained-copy");
        }
        await vi.waitFor(async () => {
          const saved = await onDisk(pair);
          expect(saved).not.toContain("/ending-pick");
          expect(saved).toContain("/unrelated-pick");
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "evicts the same slots at the cap in the window and on disk",
    async () => {
      const pair = await bootOnAAlone();
      const window = await openOnMain(pair, "at-cap", ready);
      try {
        const slots = WORKTREE_INTENT_STAGING_CAP + 1;
        for (let index = 0; index < slots; index += 1) {
          stage(window, landingDraft(`cap-${index}`), `/cap-${index}`);
        }
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain(`"/cap-${slots - 1}"`);
        });
        const disk = slotsOf(await onDisk(pair));
        const view = Object.keys(
          window.opened.staging.useWorktreeIntentStagingStore.getState()
            .intentByKey,
        ).sort();
        expect(disk).toHaveLength(WORKTREE_INTENT_STAGING_CAP);
        expect(view).toEqual(disk);
        expect(shown(window, landingDraft("cap-0"))).toBe("null");
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a sibling's branch staged while this window's primary restamp is on its way",
    async () => {
      const pair = await bootOnAAlone();
      const second = await openOnMain(pair, "restamp-w2", ready);
      const first = await openOnMain(pair, "restamp-w1", ready);
      try {
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .setIntent(LANDING, {
            entries: [worktree("/alpha", true), worktree("/beta", false)],
          });
        await vi.waitFor(() => {
          expect(shown(second, LANDING)).toContain("/beta");
        });
        const transit = holdSends(first.bridge);
        first.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .restampPrimary(LANDING, "/beta");
        second.opened.staging.useWorktreeIntentStagingStore
          .getState()
          .stageBranchName(LANDING, "/alpha", "sibling-branch");
        await vi.waitFor(async () => {
          expect(await onDisk(pair)).toContain("sibling-branch");
        });
        transit.release();

        const alpha = worktree("/alpha", false);
        const expected: WorktreeIntent = {
          entries: [
            { ...alpha, branch: { ...alpha.branch, name: "sibling-branch" } },
            worktree("/beta", true),
          ],
        };
        await vi.waitFor(() => {
          expect(
            first.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
          expect(
            second.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
        });
        const reopened = await openOnMain(pair, "restamp-reopen", ready);
        await vi.waitFor(() => {
          expect(
            reopened.opened.staging.readStagedWorktreeIntent(LANDING),
          ).toMatchObject(expected);
        });
      } finally {
        await closeWindows();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
