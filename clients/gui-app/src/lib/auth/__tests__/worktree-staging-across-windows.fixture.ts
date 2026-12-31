/**
 * Worktree staging is an account record in main. Each window shows its own
 * copy, sends named operations, and takes in the record main serves. These
 * tests drive real windows on one main process and end on what a reopened
 * window, or a fresh main process, reads.
 */
import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import type { DesktopStateTestBridge } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import * as shared from "./main-owns-retirement.fixture";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";

export const ACCOUNT = shared.ACCOUNT_A.id;
export const LANDING = shared.MOUNTED_STAGING_SLOT;

export function landingDraft(
  draftId: string,
): Extract<WorktreeStagingKey, { surface: "landing" }> {
  return { surface: "landing", hostId: LANDING.hostId, draftId };
}

export const SIBLING = landingDraft("sibling-draft");
export const NEW_CONVERSATION: WorktreeStagingKey = {
  surface: "new-conversation",
  hostId: LANDING.hostId,
  epicId: "staging-epic",
  parentId: null,
};
export const DISPATCH_SLOT = {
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

export interface StagingWindow {
  readonly opened: shared.OpenedWindow;
  readonly bridge: DesktopStateTestBridge;
}

export function local(workspacePath: string): WorktreeFolderIntent {
  return {
    kind: "local",
    workspacePath,
    repoIdentifier: null,
    isPrimary: true,
  };
}

type WorktreeEntry = Extract<WorktreeFolderIntent, { kind: "worktree" }>;

export function worktree(
  workspacePath: string,
  isPrimary: boolean,
): WorktreeEntry {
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

export function stage(
  window: StagingWindow,
  key: WorktreeStagingKey,
  workspacePath: string,
): void {
  window.opened.staging.useWorktreeIntentStagingStore
    .getState()
    .stageEntry(key, local(workspacePath));
}

export function shown(window: StagingWindow, key: WorktreeStagingKey): string {
  return JSON.stringify(
    window.opened.staging.readStagedWorktreeIntent(key) ?? null,
  );
}

export function onDisk(pair: shared.Pair): Promise<string> {
  return shared.stagedOnDisk(pair.main, ACCOUNT);
}

const opened: StagingWindow[] = [];

/**
 * A window on `pair`'s main process, bound to A's staging record. `prepare`
 * runs on its bridge before the window opens.
 */
export async function openOnMain(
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

export const ready = (): void => undefined;

/** Main's surface pins on disk, every account's. */
export async function pinsOnDisk(pair: shared.Pair): Promise<string> {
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

export async function bootOnAAlone(): Promise<shared.Pair> {
  const pair = await shared.bootOnA();
  pair.first.unmount();
  pair.second.unmount();
  return pair;
}

/** Hold this window's writes on their way to main until `release`. */
export function holdSends(bridge: DesktopStateTestBridge): { release(): void } {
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
export function holdNotices(bridge: DesktopStateTestBridge): {
  release(): void;
} {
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

export function releaseHeldLoad(bridge: DesktopStateTestBridge): void {
  const load = bridge.heldLoads.at(0);
  if (load === undefined) throw new Error("no held account load");
  bridge.releaseLoad(load.requestId);
}

export function slotsOf(text: string): readonly string[] {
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
      draftStored: true,
      textOnly: false,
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
      sendNoticeRef: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage,
      onSideChat: null,
      targetHostId: hostId,
      queueEditTargetId: null,
      supplyFiles: () => null,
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
export async function openStagingSend(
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
        heldRecordsLine: () => null,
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
      content: sendable(input.content),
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
          files: NO_FILES,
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

export async function closeWindows(): Promise<void> {
  for (const window of opened.splice(0)) window.opened.unmount();
  await Promise.resolve();
}
