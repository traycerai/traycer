import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { createHash } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DesktopStateTestBridge } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";
import { worktreeIntentStagingKey } from "@/lib/persist";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import type {
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";

function installReceiptLocks(): () => void {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let lockQueue = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, run: () => Promise<boolean>) => {
        const result = lockQueue.then(run);
        lockQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return () => {
    if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", originalLocks);
  };
}

function persistedKeys(
  value: unknown,
  path: readonly string[],
): readonly string[] {
  let record = value;
  for (const field of path) {
    if (!isFieldRecord(record)) throw new Error("missing persisted map");
    record = record[field];
  }
  if (!isFieldRecord(record)) throw new Error("missing persisted map");
  return Object.keys(record).sort();
}

function persistedStagingSlot(key: string, slot: string): unknown {
  const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
  if (!isFieldRecord(raw) || !isFieldRecord(raw.state)) return null;
  const { intentByKey } = raw.state;
  return isFieldRecord(intentByKey) ? (intentByKey[slot] ?? null) : null;
}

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
  readonly frames: readonly ChatSubscribeClientFrame[];
  readonly release: (actionId: string) => void;
  readonly reject: (actionId: string) => void;
  readonly dispose: () => void;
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
    tuiOnly: false,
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
  const userId = shared.ACCOUNT_A.id;
  const { hostId, epicId } = DISPATCH_SLOT;
  const handle = createChatSessionStore({
    hostId,
    epicId,
    chatId,
    userId,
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
    access: { role: "owner", ownerUserId: userId, canAct: true },
  });
  const dispatch = (input: ChatComposerSubmitInput): boolean =>
    handle.store.getState().sendMessage({
      content: input.content,
      sender: { type: "user", userId },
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
    expect(frames).toHaveLength(priorFrameCount + 1);
    const frame = frames.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a chat send");
    return frame;
  };
  return {
    frames,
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

interface DispatchHandBackCase {
  readonly sibling: "clear-slot" | "clear-hosts" | "replace" | "none";
  readonly later:
    | "none"
    | "set"
    | "merge"
    | "purge"
    | "merge-and-release"
    | "merge-on-commit"
    | "global-clear"
    | "send-while-held";
  readonly expected: "empty" | "old" | "new" | "both";
  readonly releaseAfterRebase: boolean;
}

const dispatchHandBackCases = new Map<string, DispatchHandBackCase>([
  [
    "a single-host clear of a consumed slot",
    {
      sibling: "clear-slot",
      later: "none",
      expected: "empty",
      releaseAfterRebase: false,
    },
  ],
  [
    "an all-host clear of a consumed slot",
    {
      sibling: "clear-hosts",
      later: "none",
      expected: "empty",
      releaseAfterRebase: false,
    },
  ],
  [
    "a hand-back without a newer staging operation",
    {
      sibling: "none",
      later: "none",
      expected: "old",
      releaseAfterRebase: false,
    },
  ],
  [
    "a sibling's replacement pick before a hand-back",
    {
      sibling: "replace",
      later: "none",
      expected: "new",
      releaseAfterRebase: true,
    },
  ],
  [
    "a refused hand-back with the same pick as the sibling",
    {
      sibling: "replace",
      later: "none",
      expected: "old",
      releaseAfterRebase: true,
    },
  ],
  [
    "a new local pick while a rejected hand-back waits",
    {
      sibling: "clear-slot",
      later: "set",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
  [
    "an explicit local replacement of an accepted hand-back",
    {
      sibling: "none",
      later: "set",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
  [
    "a new local workspace merged over a pending hand-back",
    {
      sibling: "none",
      later: "merge",
      expected: "both",
      releaseAfterRebase: false,
    },
  ],
  [
    "a new local workspace merged after a sibling clear",
    {
      sibling: "clear-slot",
      later: "merge",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
  [
    "a local workspace staged while a hand-back batch commits",
    {
      sibling: "none",
      later: "merge-on-commit",
      expected: "both",
      releaseAfterRebase: false,
    },
  ],
  [
    "a composer click during failed hand-back evidence reads",
    {
      sibling: "clear-slot",
      later: "send-while-held",
      expected: "empty",
      releaseAfterRebase: false,
    },
  ],
  [
    "a global clear with a hand-back and a fresh edit",
    {
      sibling: "none",
      later: "global-clear",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
  [
    "a partial sweep during a pending hand-back",
    {
      sibling: "none",
      later: "purge",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
  [
    "a prompt displaced after a local workspace merge",
    {
      sibling: "none",
      later: "merge-and-release",
      expected: "new",
      releaseAfterRebase: false,
    },
  ],
]);

function requireStagingSend(chat: StagingSend): StagingSendFrame {
  const sent = chat.trySend();
  if (sent === null) throw new Error("expected the chat to send");
  return sent;
}

describe("main owns retirement: sign-out lifecycle", () => {
  shared.setupMainRetirementSuite();

  it(
    "caps the merged harness effort and worktree memory maps from two windows",
    async () => {
      const pair = await shared.bootOnA();
      const accountId = shared.ACCOUNT_A.id;
      const hostId = "capped-host";
      const harnessKey = "traycer-gui-app:composer-harness-memory";
      const worktreeKey = "traycer-gui-app:worktree-intent-memory";
      const folder = (workspacePath: string) => ({
        kind: "local" as const,
        workspacePath,
        repoIdentifier: null,
        isPrimary: true,
      });
      const seeds = Array.from({ length: 200 }, (_, index) => index);
      await pair.main.writeRecord(accountId, harnessKey, {
        version: 3,
        state: {
          byHost: {
            [hostId]: {
              lastProfileByHarness: {},
              lastModelByHarness: {},
              effortByHarnessModel: Object.fromEntries(
                seeds.map((index) => [
                  `codex model-${index}`,
                  {
                    reasoningEffort: null,
                    serviceTier: null,
                    updatedAt: index,
                  },
                ]),
              ),
            },
          },
          legacy: {
            lastProfileByHarness: {},
            lastModelByHarness: {},
            effortByHarnessModel: {},
          },
        },
      });
      await pair.main.writeRecord(accountId, worktreeKey, {
        version: 2,
        state: {
          byHost: {
            [hostId]: {
              folderIntentByPath: Object.fromEntries(
                seeds.map((index) => [
                  `/folder-${index}`,
                  { intent: folder(`/folder-${index}`), updatedAt: index },
                ]),
              ),
              epicIntentByEpicId: Object.fromEntries(
                seeds.map((index) => [
                  `epic-${index}`,
                  {
                    intent: { entries: [folder(`/folder-${index}`)] },
                    updatedAt: index,
                  },
                ]),
              ),
            },
          },
          legacyFolderIntentByPath: {},
          legacyEpicIntentByEpicId: {},
        },
      });
      const open = async (id: string) => {
        const renderer = await shared.openWindow(
          pair.host,
          pair.main.openWindow(id),
          pair.bus.api(),
        );
        const { useComposerHarnessMemoryStore } =
          await import("@/stores/composer/composer-harness-memory-store");
        const { useWorktreeIntentMemoryStore } =
          await import("@/stores/worktree/worktree-intent-memory-store");
        await vi.waitFor(() => {
          expect(
            useComposerHarnessMemoryStore.getState().byHost[hostId]
              ?.effortByHarnessModel["codex model-199"],
          ).toBeDefined();
          expect(
            useWorktreeIntentMemoryStore.getState().byHost[hostId]
              ?.epicIntentByEpicId["epic-199"],
          ).toBeDefined();
        });
        return {
          renderer,
          harness: useComposerHarnessMemoryStore,
          worktree: useWorktreeIntentMemoryStore,
        };
      };
      const first = await open("capped-memory-1");
      const second = await open("capped-memory-2");
      const settings: ChatRunSettings = {
        harnessId: "codex",
        model: "first",
        reasoningEffort: null,
        serviceTier: null,
        profileId: null,
        permissionMode: "supervised",
        agentMode: "regular",
        ultracode: false,
      };
      try {
        first.harness.getState().record(hostId, settings);
        second.harness
          .getState()
          .record(hostId, { ...settings, model: "second" });
        first.worktree
          .getState()
          .setFolderIntent(hostId, folder("/first"), 200);
        second.worktree
          .getState()
          .setFolderIntent(hostId, folder("/second"), 201);
        first.worktree
          .getState()
          .setEpicIntent("first", hostId, { entries: [folder("/first")] }, 200);
        second.worktree
          .getState()
          .setEpicIntent(
            "second",
            hostId,
            { entries: [folder("/second")] },
            201,
          );
        await pair.main.flush();
        const service = await pair.main.reopen();
        const result = await service.loadAccount({
          requestId: "read-capped-maps",
          accountId,
          importReport: { kind: "failed" },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
        const retained = seeds.slice(2);
        const host = ["state", "byHost", hostId];
        expect(
          persistedKeys(result?.records[harnessKey]?.value, [
            ...host,
            "effortByHarnessModel",
          ]),
        ).toEqual(
          [
            ...retained.map((index) => `codex model-${index}`),
            "codex first",
            "codex second",
          ].sort(),
        );
        const state = result?.records[worktreeKey]?.value;
        expect(persistedKeys(state, [...host, "folderIntentByPath"])).toEqual(
          [
            ...retained.map((index) => `/folder-${index}`),
            "/first",
            "/second",
          ].sort(),
        );
        expect(persistedKeys(state, [...host, "epicIntentByEpicId"])).toEqual(
          [
            ...retained.map((index) => `epic-${index}`),
            "first",
            "second",
          ].sort(),
        );
      } finally {
        first.renderer.unmount();
        second.renderer.unmount();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each([true, false])(
    "replays a startup receipt before staging can rehydrate and preserves new staging on another mount (acknowledged: %s)",
    async (acknowledged) => {
      const pair = await shared.bootPair(
        "before-closed-signout",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false },
      );
      const key = worktreeIntentStagingKey(shared.ACCOUNT_A.id);
      shared.stageMounted(pair.first, "/before-closed-signout");
      await vi.waitFor(() =>
        expect(localStorage.getItem(key)).toContain("/before-closed-signout"),
      );
      pair.first.unmount();
      pair.second.unmount();
      const writer = await shared.openFileStore(pair.file.environment, false);
      await writer.delete();
      const reopened = new DesktopStateService({
        directory: pair.main.directory,
        routes: DESKTOP_STATE_ROUTES,
        fs: nodeDesktopStateFs,
        clock: systemDesktopStateClock,
        logger: shared.quietLogger,
        readAccountRetirements: () => writer.readAccountRetirements(),
      });
      await reopened.load();
      await reopened.loadAccount({
        requestId: "finish-startup-reconciliation",
        accountId: shared.ACCOUNT_A.id,
        importReport: { kind: "failed" },
        emailImport: null,
        admit: () => false,
        stillAdmitted: () => false,
      });
      await reopened.flush();
      expect(localStorage.getItem(key)).toContain("/before-closed-signout");

      const session = new DesktopAuthSession();
      const bus = shared.createBus(session);
      const admissions = new DesktopStateAdmissions(session);
      const handler =
        Promise.withResolvers<
          (channel: string, ...args: unknown[]) => Promise<unknown>
        >();
      const dispose = shared.registerDesktopStateRemovalIpcFor({
        session,
        service: reopened,
        admissions,
        fileStore: pair.file.store,
        bus,
        onAccountRetired: (retirement) => bus.emitAccountRetired(retirement),
        captureInvoke: handler.resolve,
      });
      const invoke = await handler.promise;
      const readReply = Promise.withResolvers<void>();
      const auth = {
        ...bus.api(),
        readAccountRetirements: async () => {
          await readReply.promise;
          return (await invoke(
            RunnerHostInvoke.authSessionReadAccountRetirements,
          )) as readonly RendererAccountRetirementStatus[] | null;
        },
        acknowledgeAccountRetirements: async (
          receipts: readonly RendererAccountRetirement[],
        ) => {
          if (acknowledged)
            await invoke(
              RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
              receipts,
            );
        },
      };
      const restoreLocks = installReceiptLocks();
      const first = await shared.openWindow(
        pair.host,
        new DesktopStateTestBridge(
          reopened,
          admissions,
          "reopened-window",
          true,
        ),
        auth,
      );
      try {
        await shared.signInAs(first, pair.host, "after-closed-signout");
        expect(localStorage.getItem(key)).toContain("/before-closed-signout");
        expect(shared.mountedStaging(first)).toBeNull();
        readReply.resolve();
        await vi.waitFor(
          () => {
            expect(localStorage.getItem(key) ?? "").not.toContain(
              "/before-closed-signout",
            );
            expect(
              first.staging.useWorktreeIntentStagingStore.persist.getOptions()
                .name,
            ).toBe(key);
          },
          { timeout: 2_000 },
        );
        expect(shared.mountedStaging(first)).toBeNull();
        shared.stageMounted(first, "/fresh-after-signout");
        await vi.waitFor(() =>
          expect(localStorage.getItem(key)).toContain("/fresh-after-signout"),
        );
        const another = await shared.openWindow(
          pair.host,
          new DesktopStateTestBridge(
            reopened,
            admissions,
            "later-window",
            true,
          ),
          auth,
        );
        try {
          await vi.waitFor(() => {
            expect(shared.mountedStaging(another)).toMatchObject({
              entries: [{ workspacePath: "/fresh-after-signout" }],
            });
          });
        } finally {
          another.unmount();
        }
        await reopened.flush();
        const afterAck = await pair.main.reopen();
        expect(await afterAck.rendererAccountRetirements()).toEqual([
          expect.objectContaining({ pending: !acknowledged }),
        ]);
      } finally {
        readReply.resolve();
        first.unmount();
        restoreLocks();
        dispose();
        admissions.dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each([
    "clear",
    "raw retirement",
    "unknown evidence",
    "different receipt",
    "two healthy writers",
    "clear all hosts across windows",
    "two healthy writers at the FIFO cap",
    "guarded dispatch release across windows",
    "an automatic host reset in a window with no staged pick",
    "an automatic host reset in a window with an outdated staged pick",
    ...dispatchHandBackCases.keys(),
    "clear with an un-reloaded sibling",
    "reopen after a committed cutoff before the renderer sweep",
    "a replacement account admission while receipt cleanup is held",
  ] as const)(
    "rechecks an outstanding account staging write after %s",
    async (scenario) => {
      const pair = await shared.bootPair(
        "staging-lifetime-original",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: scenario === "raw retirement",
        },
      );
      pair.first.unmount();
      pair.second.unmount();
      const invoker =
        Promise.withResolvers<
          (channel: string, ...args: unknown[]) => Promise<unknown>
        >();
      const stop = shared.registerDesktopStateRemovalIpcFor({
        session: pair.session,
        service: pair.main.service,
        admissions: pair.main.admissions,
        fileStore: pair.file.store,
        bus: pair.bus,
        onAccountRetired: (event) => pair.bus.emitAccountRetired(event),
        captureInvoke: invoker.resolve,
      });
      const invoke = await invoker.promise;
      const read = async () =>
        (await invoke(RunnerHostInvoke.authSessionReadAccountRetirements)) as
          | readonly RendererAccountRetirementStatus[]
          | null;
      const live = {
        ...pair.bus.api(),
        readAccountRetirements: read,
        acknowledgeAccountRetirements: async (
          values: readonly RendererAccountRetirement[],
        ) => {
          await invoke(
            RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
            values,
          );
        },
      };
      const entered = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      let holdNext = false;
      let unavailable = false;
      let failedReceiptReads = 0;
      let holdCleanup = false;
      let holdWriteEvidence = false;
      const writeEvidence = Promise.withResolvers<void>();
      const cleanupStarted = Promise.withResolvers<void>();
      const delayed: Array<() => void> = [];
      const writer = {
        ...live,
        onChange: (hear: Parameters<typeof live.onChange>[0]) =>
          live.onChange((value) => delayed.push(() => hear(value))),
        onAccountRetired: (hear: Parameters<typeof live.onAccountRetired>[0]) =>
          live.onAccountRetired((value) => {
            if (
              scenario ===
              "a replacement account admission while receipt cleanup is held"
            ) {
              holdCleanup = true;
              hear(value);
            } else delayed.push(() => hear(value));
          }),
        readAccountRetirements: async () => {
          if (holdWriteEvidence) {
            holdWriteEvidence = false;
            await writeEvidence.promise;
          }
          if (holdCleanup) {
            cleanupStarted.resolve();
            await held.promise;
          }
          if (holdNext) {
            holdNext = false;
            const snapshot = await read();
            entered.resolve();
            await held.promise;
            if (scenario === "unknown evidence" || unavailable) {
              failedReceiptReads += 1;
              return null;
            }
            if (scenario === "different receipt")
              return [
                {
                  accountHash: createHash("sha256")
                    .update(shared.ACCOUNT_A.id)
                    .digest("hex")
                    .slice(0, 16),
                  id: "1b656892-faf3-4158-8795-4cf29bb81244",
                  emailHashes: [],
                  pending: false,
                },
              ];
            return snapshot;
          }
          if (!unavailable) return read();
          failedReceiptReads += 1;
          return null;
        },
      };
      const windows: shared.OpenedWindow[] = [];
      const restore = installReceiptLocks();
      const key = worktreeIntentStagingKey(shared.ACCOUNT_A.id);
      const open = async (
        id: string,
        auth: typeof live,
      ): Promise<shared.OpenedWindow> => {
        const window = await shared.openWindow(
          pair.host,
          pair.main.openWindow(id),
          auth,
        );
        windows.push(window);
        await vi.waitFor(() =>
          expect(
            window.staging.useWorktreeIntentStagingStore.persist.getOptions()
              .name,
          ).toBe(key),
        );
        return window;
      };
      const handBackCase = dispatchHandBackCases.get(scenario);
      try {
        const second = await open("lifetime-w2", writer);
        let firstAuth = live;
        if (scenario === "raw retirement") {
          firstAuth = {
            ...live,
            onChange: (hear) =>
              live.onChange((value) => {
                if (value.credentialEnd?.retired === true)
                  delayed.push(() => hear(value));
                else hear(value);
              }),
          };
        } else if (scenario === "unknown evidence") {
          firstAuth = {
            ...live,
            readAccountRetirements: () =>
              unavailable ? Promise.resolve(null) : read(),
          };
        } else if (handBackCase !== undefined) {
          firstAuth = {
            ...live,
            readAccountRetirements: writer.readAccountRetirements,
          };
        }
        const first = await open("lifetime-w1", firstAuth);
        const queuedPick =
          scenario === "unknown evidence"
            ? "queued-branch"
            : "/queued-worktree";
        const worktrees = second.staging.useWorktreeIntentStagingStore;
        const siblingSlot = {
          ...shared.MOUNTED_STAGING_SLOT,
          draftId: "sibling-draft",
        };
        const stageSibling = (): void => {
          first.staging.useWorktreeIntentStagingStore
            .getState()
            .stageEntry(siblingSlot, {
              kind: "local",
              workspacePath: "/sibling-draft",
              repoIdentifier: null,
              isPrimary: true,
            });
        };
        if (
          scenario ===
          "a replacement account admission while receipt cleanup is held"
        ) {
          shared.stageMounted(second, "/old-admission");
          await vi.waitFor(() =>
            expect(localStorage.getItem(key)).toContain("/old-admission"),
          );
          const other = await shared.openFileStore(
            pair.file.environment,
            false,
          );
          await other.delete();
          const receipts = await other.readAccountRetirements();
          await pair.main.service.observeAccountRetirements(receipts);
          await cleanupStarted.promise;
          holdWriteEvidence = true;
          shared.stageMounted(second, "/new-admission");
          expect(JSON.stringify(shared.mountedStaging(second))).toContain(
            "/new-admission",
          );
          expect(localStorage.getItem(key)).not.toContain("/new-admission");
          const refreshed = Promise.withResolvers<void>();
          const stopRefresh = second.hearRetirement(() => refreshed.resolve());
          held.resolve();
          await refreshed.promise;
          stopRefresh();
          worktrees.getState().stageEntry(siblingSlot, {
            kind: "local",
            workspacePath: "/also-new",
            repoIdentifier: null,
            isPrimary: true,
          });
          writeEvidence.resolve();
          await vi.waitFor(() => {
            expect(localStorage.getItem(key) ?? "").toContain("/new-admission");
            expect(localStorage.getItem(key) ?? "").toContain("/also-new");
          });
          expect(JSON.stringify(shared.mountedStaging(second))).toContain(
            "/new-admission",
          );
          const reopened = await open("renewed-admission-reopen", live);
          const storage = JSON.stringify(shared.mountedStaging(reopened));
          expect(storage).toContain("/new-admission");
          expect(storage).not.toContain("/old-admission");
          expect(
            JSON.stringify(
              reopened.staging.readStagedWorktreeIntent(siblingSlot),
            ),
          ).toContain("/also-new");
          return;
        }
        if (
          scenario === "clear with an un-reloaded sibling" ||
          scenario ===
            "reopen after a committed cutoff before the renderer sweep"
        ) {
          shared.stageMounted(second, "/before-clear");
          await vi.waitFor(() =>
            expect(localStorage.getItem(key)).toContain("/before-clear"),
          );
          if (scenario === "clear with an un-reloaded sibling") {
            const { clearAllPersistedStores } =
              await import("@/lib/persist/wipe");
            await clearAllPersistedStores({ hostClear: null });
            shared.stageMounted(second, "/after-clear");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/after-clear"),
            );
            const reopened = await open("sibling-clear-reopen", live);
            const stored = JSON.stringify(shared.mountedStaging(reopened));
            expect(stored).toContain("/after-clear");
            expect(stored).not.toContain("/before-clear");
            return;
          }
          await pair.main.service.clear({
            requestId: "clear-before-renderer-exits",
          });
          expect(localStorage.getItem(key)).toContain("/before-clear");
          for (const mounted of windows.splice(0)) mounted.unmount();
          const restarted = await pair.main.reopen();
          const admissions = new DesktopStateAdmissions(pair.session);
          const registered =
            Promise.withResolvers<
              (channel: string, ...args: unknown[]) => Promise<unknown>
            >();
          const dispose = shared.registerDesktopStateRemovalIpcFor({
            session: pair.session,
            service: restarted,
            admissions,
            fileStore: pair.file.store,
            bus: pair.bus,
            onAccountRetired: (retirement) =>
              pair.bus.emitAccountRetired(retirement),
            captureInvoke: registered.resolve,
          });
          const freshInvoke = await registered.promise;
          const afterRestart = {
            ...live,
            readAccountRetirements: async () =>
              (await freshInvoke(
                RunnerHostInvoke.authSessionReadAccountRetirements,
              )) as readonly RendererAccountRetirementStatus[] | null,
          };
          const reopen = async (id: string): Promise<shared.OpenedWindow> => {
            const mounted = await shared.openWindow(
              pair.host,
              new DesktopStateTestBridge(restarted, admissions, id, true),
              afterRestart,
            );
            windows.push(mounted);
            await vi.waitFor(() =>
              expect(
                mounted.staging.useWorktreeIntentStagingStore.persist.getOptions()
                  .name,
              ).toBe(key),
            );
            return mounted;
          };
          try {
            const mounted = await reopen("after-cutoff");
            expect(shared.mountedStaging(mounted)).toBeNull();
            expect(localStorage.getItem(key)).toBeNull();
            shared.stageMounted(mounted, "/fresh-after-cutoff");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain(
                "/fresh-after-cutoff",
              ),
            );
            const fresh = await reopen("fresh-after-cutoff");
            expect(JSON.stringify(shared.mountedStaging(fresh))).toContain(
              "/fresh-after-cutoff",
            );
          } finally {
            dispose();
            admissions.dispose();
          }
          return;
        }
        if (scenario === "two healthy writers") {
          const sent = Promise.withResolvers<void>();
          const write = localStorage.setItem.bind(localStorage);
          const observed = vi
            .spyOn(Storage.prototype, "setItem")
            .mockImplementation((name, value) => {
              if (name === key && value.includes("/second-draft"))
                sent.resolve();
              write(name, value);
            });
          try {
            stageSibling();
            shared.stageMounted(second, "/second-draft");
            await sent.promise;
            await navigator.locks.request(
              "traycer-account-retirement",
              () => undefined,
            );
          } finally {
            observed.mockRestore();
          }
          const reopened = await open("healthy-staging-reopen", live);
          expect(JSON.stringify(shared.mountedStaging(reopened))).toContain(
            "/second-draft",
          );
          expect(
            JSON.stringify(
              reopened.staging.readStagedWorktreeIntent(siblingSlot),
            ),
          ).toContain("/sibling-draft");
          return;
        }
        const verifyClearOperations = async (): Promise<boolean> => {
          if (
            scenario ===
              "an automatic host reset in a window with no staged pick" ||
            scenario ===
              "an automatic host reset in a window with an outdated staged pick"
          ) {
            if (
              scenario ===
              "an automatic host reset in a window with an outdated staged pick"
            ) {
              shared.stageMounted(second, "/older-staged-pick");
              await vi.waitFor(() =>
                expect(localStorage.getItem(key)).toContain(
                  "/older-staged-pick",
                ),
              );
            } else {
              expect(shared.mountedStaging(second)).toBeNull();
            }
            shared.stageMounted(first, "/staged-by-sibling");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/staged-by-sibling"),
            );
            worktrees.getState().clearObserved(shared.MOUNTED_STAGING_SLOT);
            const reopened = await open("following-host-reset-reopen", live);
            expect(
              reopened.staging
                .readStagedWorktreeIntent(shared.MOUNTED_STAGING_SLOT)
                ?.entries.map((entry) => entry.workspacePath),
            ).toContain("/staged-by-sibling");
            return true;
          }
          return false;
        };
        const verifyDispatchHandBack = async (
          dispatchCase: DispatchHandBackCase,
        ): Promise<void> => {
          const chat = await openStagingSend(
            DISPATCH_SLOT.ownerId,
            dispatchCase.later === "send-while-held",
          );
          const unrelated = await openStagingSend("unrelated-chat", false);
          const staging =
            first.staging.useWorktreeIntentStagingStore.getState();
          const older = {
            kind: "worktree",
            workspacePath: "/consumed-pick",
            repoIdentifier: null,
            isPrimary: true,
            branch: {
              type: "new",
              name: "consumed-branch",
              source: "swept-source",
              carryUncommittedChanges: false,
            },
            scripts: null,
          } satisfies WorktreeFolderIntent;
          const newer: WorktreeFolderIntent = {
            ...older,
            workspacePath: "/newer-pick",
            isPrimary: dispatchCase.later !== "purge",
            branch: { ...older.branch, source: "main" },
          };
          const original: WorktreeIntent =
            dispatchCase.later === "purge"
              ? { entries: [older, newer] }
              : { entries: [older] };
          const replacement: WorktreeIntent = { entries: [newer] };
          const prepareSibling = async (
            sibling: DispatchHandBackCase,
          ): Promise<void> => {
            switch (sibling.sibling) {
              case "clear-slot":
                worktrees.getState().clear(DISPATCH_SLOT);
                break;
              case "clear-hosts":
                worktrees
                  .getState()
                  .clearForAllHosts({ ...DISPATCH_SLOT, hostId: "host-y" });
                break;
              case "replace":
                worktrees
                  .getState()
                  .setIntent(
                    DISPATCH_SLOT,
                    sibling.expected === "old" ? original : replacement,
                  );
                await vi.waitFor(() =>
                  expect(localStorage.getItem(key)).toContain(
                    sibling.expected === "old"
                      ? "/consumed-pick"
                      : "/newer-pick",
                  ),
                );
                break;
              case "none":
                expect(
                  persistedKeys(
                    JSON.parse(localStorage.getItem(key) ?? "null"),
                    ["state", "consumeIdBySlot"],
                  ),
                ).toEqual([
                  first.staging.worktreeStagingKeyString(DISPATCH_SLOT),
                ]);
                break;
            }
          };
          staging.setIntent(DISPATCH_SLOT, original);
          try {
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/consumed-pick"),
            );
            const sent = requireStagingSend(chat);
            expect(sent.worktreeIntent).toEqual(original);
            await vi.waitFor(() =>
              expect(localStorage.getItem(key) ?? "").not.toContain(
                "/consumed-pick",
              ),
            );
            await prepareSibling(dispatchCase);
            await open("before-hand-back", live);
            holdNext = true;
            chat.reject(sent.clientActionId);
            await entered.promise;
            expect
              .soft(first.staging.readStagedWorktreeIntent(DISPATCH_SLOT))
              .toEqual(original);
            const handBackRevision =
              first.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT);

            if (dispatchCase.later === "send-while-held") {
              unavailable = true;
              held.resolve();
              await vi.waitFor(() =>
                expect(failedReceiptReads).toBeGreaterThanOrEqual(2),
              );
              const shown =
                first.staging.readStagedWorktreeIntent(DISPATCH_SLOT);
              expect(shown).toEqual(original);
              const clicked = chat.clickSend();
              expect(clicked?.worktreeIntent).toEqual(shown);
              expect(
                first.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
              ).toBeNull();
              expect(requireStagingSend(unrelated).worktreeIntent).toBeNull();
              const clickedRevision =
                first.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT);
              unavailable = false;
              await vi.waitFor(
                () => {
                  expect(
                    first.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT),
                  ).toBeGreaterThan(clickedRevision);
                },
                { timeout: 3_000 },
              );
              const reopened = await open("after-wal-recovery", live);
              for (const window of [first, second, reopened]) {
                expect(
                  window.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
                ).toBeNull();
              }
              expect(
                persistedStagingSlot(
                  key,
                  first.staging.worktreeStagingKeyString(DISPATCH_SLOT),
                ),
              ).toBeNull();
              expect(chat.frames).toHaveLength(2);
              expect(chat.frames[1]).toBe(clicked);
              return;
            }
            const stageWhileCommitting = async (): Promise<void> => {
              const appended = Promise.withResolvers<void>();
              const write = localStorage.setItem.bind(localStorage);
              const writes = vi
                .spyOn(Storage.prototype, "setItem")
                .mockImplementation((name, value) => {
                  write(name, value);
                  if (name !== key) return;
                  writes.mockRestore();
                  holdWriteEvidence = true;
                  staging.stageEntry(DISPATCH_SLOT, newer);
                  appended.resolve();
                });
              try {
                held.resolve();
                await appended.promise;
                expect(
                  first.staging.readStagedWorktreeIntent(DISPATCH_SLOT)
                    ?.entries,
                ).toHaveLength(2);
              } finally {
                writes.mockRestore();
                writeEvidence.resolve();
              }
            };
            switch (dispatchCase.later) {
              case "set":
                staging.setIntent(DISPATCH_SLOT, replacement);
                break;
              case "merge":
              case "merge-and-release":
                staging.stageEntry(DISPATCH_SLOT, newer);
                expect(
                  first.staging.readStagedWorktreeIntent(DISPATCH_SLOT)
                    ?.entries,
                ).toHaveLength(2);
                expect(requireStagingSend(unrelated).worktreeIntent).toBeNull();
                if (dispatchCase.later === "merge-and-release") {
                  chat.release(sent.clientActionId);
                  expect
                    .soft(first.staging.readStagedWorktreeIntent(DISPATCH_SLOT))
                    .toEqual(replacement);
                }
                break;
              case "purge":
                staging.purgeRemovedWorktreeIntents(DISPATCH_SLOT.hostId, {
                  worktreePaths: new Set(),
                  branches: [{ repoIdentifier: null, branch: "swept-source" }],
                });
                expect
                  .soft(first.staging.readStagedWorktreeIntent(DISPATCH_SLOT))
                  .toEqual(replacement);
                break;
              case "global-clear": {
                const { clearAllPersistedStores } =
                  await import("@/lib/persist/wipe");
                await clearAllPersistedStores({ hostClear: null });
                expect(
                  first.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
                ).toBeNull();
                staging.stageEntry(DISPATCH_SLOT, newer);
                await vi.waitFor(() =>
                  expect(localStorage.getItem(key)).toContain("/newer-pick"),
                );
                break;
              }
              case "merge-on-commit":
                await stageWhileCommitting();
                break;
              case "none":
                break;
            }
            held.resolve();
            const expectedByCase = {
              empty: null,
              old: original,
              new: replacement,
              both: { entries: [{ ...older, isPrimary: false }, newer] },
            };
            const expected = expectedByCase[dispatchCase.expected];
            const slot = first.staging.worktreeStagingKeyString(DISPATCH_SLOT);
            await vi.waitFor(() => {
              expect(
                first.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
              ).toEqual(expected);
              expect(persistedStagingSlot(key, slot)).toEqual(expected);
              if (dispatchCase.releaseAfterRebase) {
                expect(
                  first.staging.stagedWorktreeIntentRevision(DISPATCH_SLOT),
                ).toBeGreaterThan(handBackRevision);
              }
            });
            const reopened = await open("after-hand-back", live);
            if (dispatchCase.releaseAfterRebase) {
              chat.release(sent.clientActionId);
              const afterRelease = await open("after-prompt-release", live);
              expect
                .soft(
                  afterRelease.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
                )
                .toEqual(expected);
            }
            expect
              .soft(first.staging.readStagedWorktreeIntent(DISPATCH_SLOT))
              .toEqual(expected);
            expect
              .soft(reopened.staging.readStagedWorktreeIntent(DISPATCH_SLOT))
              .toEqual(expected);
            expect(requireStagingSend(chat).worktreeIntent).toEqual(expected);
            const afterSend = await open("after-restored-pick-dispatch", live);
            expect(
              afterSend.staging.readStagedWorktreeIntent(DISPATCH_SLOT),
            ).toBeNull();
          } finally {
            chat.dispose();
            unrelated.dispose();
          }
        };
        const verifyLiveOperations = async (): Promise<boolean> => {
          if (scenario === "clear all hosts across windows") {
            shared.stageMounted(first, "/hidden-on-host-x");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/hidden-on-host-x"),
            );
            const hostY = { ...shared.MOUNTED_STAGING_SLOT, hostId: "host-y" };
            worktrees.getState().stageEntry(hostY, {
              kind: "local",
              workspacePath: "/visible-on-host-y",
              repoIdentifier: null,
              isPrimary: true,
            });
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/visible-on-host-y"),
            );
            worktrees.getState().clearForAllHosts(hostY);
            await vi.waitFor(() =>
              expect(localStorage.getItem(key) ?? "").not.toContain(
                "/visible-on-host-y",
              ),
            );
            const reopened = await open("clear-all-hosts-reopen", live);
            expect(shared.mountedStaging(reopened)).toBeNull();
            expect(reopened.staging.readStagedWorktreeIntent(hostY)).toBeNull();
            return true;
          }
          if (scenario === "two healthy writers at the FIFO cap") {
            const defaults =
              first.staging.useWorktreeIntentStagingStore.getState();
            for (let index = 0; index < 100; index++) {
              defaults.stageEntry(
                {
                  surface: "landing",
                  hostId: shared.MOUNTED_STAGING_SLOT.hostId,
                  draftId: `full-${index}`,
                },
                {
                  kind: "local",
                  workspacePath: `/full-${index}`,
                  repoIdentifier: null,
                  isPrimary: true,
                },
              );
            }
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain('"/full-99"'),
            );
            defaults.stageEntry(
              {
                surface: "landing",
                hostId: shared.MOUNTED_STAGING_SLOT.hostId,
                draftId: "full-0",
              },
              {
                kind: "local",
                workspacePath: "/updated-oldest",
                repoIdentifier: null,
                isPrimary: true,
              },
            );
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/updated-oldest"),
            );
            const atCap = await open("window-at-cap", live);
            atCap.staging.useWorktreeIntentStagingStore
              .getState()
              .stageEntry(siblingSlot, {
                kind: "local",
                workspacePath: "/new-at-cap",
                repoIdentifier: null,
                isPrimary: true,
              });
            shared.stageMounted(first, "/second-at-cap");
            await vi.waitFor(() => {
              expect(localStorage.getItem(key)).toContain("/new-at-cap");
              expect(localStorage.getItem(key)).toContain("/second-at-cap");
            });
            const reopened = await open("staging-cap-reopen", live);
            const intents =
              reopened.staging.useWorktreeIntentStagingStore.getState()
                .intentByKey;
            expect(Object.keys(intents)).toHaveLength(100);
            expect(JSON.stringify(intents)).not.toContain("/updated-oldest");
            expect(JSON.stringify(intents)).not.toContain('"/full-1"');
            return true;
          }
          if (scenario === "guarded dispatch release across windows") {
            shared.stageMounted(first, "/dispatch-capture");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain("/dispatch-capture"),
            );
            const atCapture = await open("window-with-dispatch-capture", live);
            const revision = atCapture.staging.stagedWorktreeIntentRevision(
              shared.MOUNTED_STAGING_SLOT,
            );
            const dispatch =
              atCapture.staging.useWorktreeIntentStagingStore.getState();
            shared.stageMounted(first, "/fresh-sibling-choice");
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain(
                "/fresh-sibling-choice",
              ),
            );
            dispatch.releaseIntentForDispatch(
              shared.MOUNTED_STAGING_SLOT,
              revision,
            );
            const afterRelease = await open("guarded-dispatch-release", live);
            expect(
              JSON.stringify(shared.mountedStaging(afterRelease)),
            ).toContain("/fresh-sibling-choice");
            dispatch.restoreIntentForDispatch(
              shared.MOUNTED_STAGING_SLOT,
              {
                entries: [
                  {
                    kind: "local",
                    workspacePath: "/late-hand-back",
                    repoIdentifier: null,
                    isPrimary: true,
                  },
                ],
              },
              "stale-dispatch",
            );
            const afterRestore = await open("guarded-dispatch-restore", live);
            expect(
              JSON.stringify(shared.mountedStaging(afterRestore)),
            ).toContain("/fresh-sibling-choice");
            expect(
              JSON.stringify(shared.mountedStaging(afterRestore)),
            ).not.toContain("/late-hand-back");

            const worktree = {
              kind: "worktree" as const,
              workspacePath: "/fresh-sibling-choice",
              repoIdentifier: null,
              isPrimary: true,
              branch: {
                type: "new" as const,
                name: "intentionally-picked",
                source: "main",
                carryUncommittedChanges: false,
              },
              scripts: null,
            };
            first.staging.useWorktreeIntentStagingStore
              .getState()
              .stageEntry(shared.MOUNTED_STAGING_SLOT, worktree);
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toContain(
                "intentionally-picked",
              ),
            );
            dispatch.seedIntent(shared.MOUNTED_STAGING_SLOT, {
              entries: [
                {
                  ...worktree,
                  branch: {
                    ...worktree.branch,
                    name: "unresolved-old-summary",
                  },
                },
              ],
            });
            const afterSeed = await open("guarded-staging-after-seed", live);
            expect(JSON.stringify(shared.mountedStaging(afterSeed))).toContain(
              "intentionally-picked",
            );
            expect(
              JSON.stringify(shared.mountedStaging(afterSeed)),
            ).not.toContain("unresolved-old-summary");
            return true;
          }
          if (await verifyClearOperations()) return true;
          if (handBackCase === undefined) return false;
          await verifyDispatchHandBack(handBackCase);
          return true;
        };
        if (await verifyLiveOperations()) return;
        const verifyFault = async (): Promise<void> => {
          if (scenario === "unknown evidence") {
            worktrees.getState().stageEntry(shared.MOUNTED_STAGING_SLOT, {
              kind: "worktree",
              workspacePath: "/last-committed",
              repoIdentifier: null,
              isPrimary: true,
              branch: {
                type: "new",
                name: "old-branch",
                source: "main",
                carryUncommittedChanges: false,
              },
              scripts: null,
            });
          } else {
            shared.stageMounted(second, "/last-committed");
          }
          await vi.waitFor(() =>
            expect(localStorage.getItem(key)).toContain("/last-committed"),
          );
          holdNext = true;
          if (scenario === "unknown evidence") {
            worktrees
              .getState()
              .stageBranchName(
                shared.MOUNTED_STAGING_SLOT,
                "/last-committed",
                queuedPick,
              );
          } else {
            shared.stageMounted(second, queuedPick);
          }
          await entered.promise;

          if (scenario === "clear") {
            const { clearAllPersistedStores } =
              await import("@/lib/persist/wipe");
            await clearAllPersistedStores({ hostClear: null });
            expect(localStorage.getItem(key)).toBeNull();
          } else if (scenario === "raw retirement") {
            pair.file.gate.open = false;
            await shared.removeOutside(pair);
            expect(await read()).toEqual([]);
            await vi.waitFor(() =>
              expect(localStorage.getItem(key)).toBeNull(),
            );
          } else if (scenario === "unknown evidence") {
            unavailable = true;
            stageSibling();
          }

          held.resolve();
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          if (scenario === "unknown evidence") {
            expect(localStorage.getItem(key)).not.toContain(queuedPick);
            unavailable = false;
            await vi.waitFor(
              () => expect(localStorage.getItem(key)).toContain(queuedPick),
              { timeout: 3_000 },
            );
          } else if (scenario === "different receipt") {
            expect(localStorage.getItem(key)).not.toContain(queuedPick);
          } else {
            expect(localStorage.getItem(key)).toBeNull();
          }
          if (scenario === "raw retirement")
            await shared.signInAs(first, pair.host, "after-raw-retirement");
          const reopened = await open("lifetime-reopen", live);
          if (scenario === "unknown evidence") {
            expect(JSON.stringify(shared.mountedStaging(reopened))).toContain(
              queuedPick,
            );
            expect(
              JSON.stringify(
                reopened.staging.readStagedWorktreeIntent(siblingSlot),
              ),
            ).toContain("/sibling-draft");
          } else if (scenario === "different receipt") {
            expect(
              JSON.stringify(shared.mountedStaging(reopened)),
            ).not.toContain(queuedPick);
          } else {
            expect(shared.mountedStaging(reopened)).toBeNull();
          }
        };
        await verifyFault();
      } finally {
        held.resolve();
        writeEvidence.resolve();
        for (const window of windows) window.unmount();
        restore();
        stop();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "refuses staging from a window whose retirement and auth end have not arrived",
    async () => {
      const pair = await shared.bootPair(
        "before-held-delivery",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false },
      );
      pair.first.unmount();
      pair.second.unmount();
      const receipts =
        Promise.withResolvers<
          (channel: string, ...args: unknown[]) => Promise<unknown>
        >();
      const stop = shared.registerDesktopStateRemovalIpcFor({
        session: pair.session,
        service: pair.main.service,
        admissions: pair.main.admissions,
        fileStore: pair.file.store,
        bus: pair.bus,
        onAccountRetired: (event) => pair.bus.emitAccountRetired(event),
        captureInvoke: receipts.resolve,
      });
      const invoke = await receipts.promise;
      const read = async () =>
        (await invoke(RunnerHostInvoke.authSessionReadAccountRetirements)) as
          | readonly RendererAccountRetirementStatus[]
          | null;
      const live = {
        ...pair.bus.api(),
        readAccountRetirements: read,
        acknowledgeAccountRetirements: async (
          values: readonly RendererAccountRetirement[],
        ) => {
          await invoke(
            RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
            values,
          );
        },
      };
      const delayed: Array<() => void> = [];
      const stale: typeof live = {
        ...live,
        onChange: (hear) =>
          live.onChange((projection) => {
            delayed.push(() => hear(projection));
          }),
        onAccountRetired: (hear) =>
          live.onAccountRetired((receipt) => {
            delayed.push(() => hear(receipt));
          }),
      };
      const windows: shared.OpenedWindow[] = [];
      const restoreLocks = installReceiptLocks();
      const key = worktreeIntentStagingKey(shared.ACCOUNT_A.id);
      const open = async (
        id: string,
        auth: typeof live,
      ): Promise<shared.OpenedWindow> => {
        const window = await shared.openWindow(
          pair.host,
          pair.main.openWindow(id),
          auth,
        );
        windows.push(window);
        await vi.waitFor(() => {
          expect(
            window.staging.useWorktreeIntentStagingStore.persist.getOptions()
              .name,
          ).toBe(key);
        });
        return window;
      };
      try {
        const first = await open("receipt-w1", live);
        const second = await open("receipt-w2", stale);
        shared.stageMounted(second, "/before-retirement");
        await vi.waitFor(() =>
          expect(localStorage.getItem(key)).toContain("/before-retirement"),
        );
        pair.file.gate.open = false;
        await pair.file.store.deleteIfAccount(shared.ACCOUNT_A.id);
        await vi.waitFor(async () => {
          expect(await read()).toEqual([
            expect.objectContaining({ pending: false }),
          ]);
          expect(localStorage.getItem(key)).toBeNull();
        });
        expect(shared.windowFace(second).userId).toBe(shared.ACCOUNT_A.id);
        expect(delayed.length).toBeGreaterThanOrEqual(2);
        shared.stageMounted(second, "/stale-after-ack");
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );

        await shared.signInAs(first, pair.host, "after-held-delivery");
        const reopened = await open("receipt-reopen", live);
        expect(shared.mountedStaging(reopened)).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();

        shared.stageMounted(reopened, "/fresh-after-held-delivery");
        await vi.waitFor(() =>
          expect(localStorage.getItem(key)).toContain(
            "/fresh-after-held-delivery",
          ),
        );
        for (const deliver of delayed.splice(0)) deliver();
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        await vi.waitFor(() =>
          expect(JSON.stringify(shared.mountedStaging(second))).not.toContain(
            "/stale-after-ack",
          ),
        );
        expect(localStorage.getItem(key)).toContain(
          "/fresh-after-held-delivery",
        );
      } finally {
        for (const window of windows) window.unmount();
        restoreLocks();
        stop();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "clears A's mounted staging on a receipt-only retirement and keeps B's staging",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const disposer = shared.registerDesktopStateRemovalIpc(pair);
      const otherStore = await shared.openFileStore(
        pair.file.environment,
        false,
      );
      try {
        const stagingKey = worktreeIntentStagingKey("user-1");
        const otherKey = shared.stage("user-2", "keep-other-staging");
        shared.stageMounted(pair.first, "/coalesced-a1-staging");
        shared.stageMounted(pair.second, "/coalesced-a1-staging");
        await vi.waitFor(() => {
          expect(shared.mountedStaging(pair.first)).not.toBeNull();
          expect(shared.mountedStaging(pair.second)).not.toBeNull();
          expect(localStorage.getItem(stagingKey)).toContain(
            "/coalesced-a1-staging",
          );
        });
        await otherStore.delete();
        const next = shared.signedInSnapshot(
          "account-a2-token",
          shared.PROFILE_A,
        );
        pair.session.set(next);
        const receipts = await pair.file.store.readAccountRetirements();
        expect(receipts).toHaveLength(1);
        await pair.main.service.observeAccountRetirements(receipts);
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();
        expect(localStorage.getItem(stagingKey)).toBeNull();
        expect(localStorage.getItem(otherKey)).toBe("keep-other-staging");
        expect(pair.session.get().token).toBe(next.token);

        await otherStore.signIn(
          { token: "other-token", refreshToken: "other-refresh" },
          shared.ACCOUNT_B,
        );
        await otherStore.delete();
        await pair.main.service.observeAccountRetirements(
          await otherStore.readAccountRetirements(),
        );
        expect(localStorage.getItem(otherKey)).toBeNull();
        expect(pair.session.get().token).toBe(next.token);
      } finally {
        disposer();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "resets mounted account preferences while the WAL is held and restores them on recovery",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const disposer = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const firstSurface = pair.first.surface.useSurfaceHostSelectionStore;
        const secondSurface = pair.second.surface.useSurfaceHostSelectionStore;
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections.surface).toBe("saved-a");
          expect(secondSurface.getState().selections.surface).toBe("saved-a");
        });
        await pair.main.service.observeAccountRetirements(null);
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections).toEqual({});
          expect(secondSurface.getState().selections).toEqual({});
        });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));

        await pair.main.service.observeAccountRetirements([]);
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections.surface).toBe("saved-a");
          expect(secondSurface.getState().selections.surface).toBe("saved-a");
        });
      } finally {
        disposer();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3. sign-out removes a pending first device credential",
    async () => {
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      pair.bus.holdTokens.add("first-a-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "first-a-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "first-a-token");
        expect(pair.session.get().status).toBe("signed-out");
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );

        expect(await pair.first.service.signOut()).toBe(true);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);

        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().token).toBeNull();
        expect(shared.windowFace(pair.first).status).toBe("signed-out");
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(
          localStorage.getItem(worktreeIntentStagingKey("user-1")),
        ).toBeNull();
      } finally {
        pair.bus.releaseHolds();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3b. cancelling a pending B sign-in does not restore displaced A over C",
    async () => {
      const pair = await shared.bootOnA();
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.bus.holdTokens.add("account-b-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "account-b-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-b-token");
        await pair.file.store.signIn(
          { token: "account-c-token", refreshToken: "account-c-refresh" },
          shared.ACCOUNT_C,
        );

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-c-token",
          refreshToken: "account-c-refresh",
          user: shared.ACCOUNT_C,
        });
        expect(pair.session.get().token).toBe("account-c-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3c. signing out pending A1 removes the current same-account A2 pair",
    async () => {
      const pair = await shared.bootOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-a1-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "account-a1-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-a1-token");
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );

        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          shared.ACCOUNT_A,
        );
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: shared.ACCOUNT_A,
        });

        await expect(pair.first.service.signOut()).resolves.toBe(true);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);
        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(shared.windowFace(pair.first).status).toBe("signed-out");
          expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        });
        expect(pair.session.get().token).toBeNull();
        expect(await pair.file.store.get()).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each(["the same store", "another store"] as const)(
    "a set that starts after pending A1 cancellation cannot restore the principal after %s saves A2",
    async (writer) => {
      const key = createSigningKey("cancelled-pending-a1", "bearer");
      const a1 = key.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installMainBearerFetch(key);
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      pair.file.gate.open = false;
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token: a1, refreshToken: "pending-a1-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");

        const replacement =
          writer === "the same store"
            ? pair.file.store
            : await shared.openFileStore(pair.file.environment, false);
        const a2 = {
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
        };
        await expect(replacement.signIn(a2, shared.ACCOUNT_A)).resolves.toBe(
          "saved",
        );
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
            "user-1",
            a1,
          ),
        ).resolves.toEqual({
          kind: "deleted",
          accountId: "user-1",
          token: a2.token,
        });
        await pair.main.flush();
        expect(await pair.file.store.get()).toBeNull();

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(a1, shared.PROFILE_A),
          ),
        ).resolves.toEqual({ outcome: "superseded" });
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3d. cancelling B restores the latest displaced A refresh pair",
    async () => {
      const pair = await shared.bootOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-b-token");
      try {
        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          shared.ACCOUNT_A,
        );
        await shared.beginSignIn(pair.first, pair.host, "account-b-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-b-token");

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);

        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: shared.ACCOUNT_A,
        });
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );
        expect(pair.session.get().token).not.toBe("account-a-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3e. cancel restore to B fences a sibling A verification before its reply",
    async () => {
      const signingKey = createSigningKey("account-scope-fixture", "bearer");
      const accountAToken = signingKey.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      let jwksRequests = 0;
      const jwksReply = Promise.withResolvers<Response>();
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installFetch(
        (input, init) => {
          if (shared.requestUrl(input) === "http://localhost:5005/api/jwks") {
            jwksRequests += 1;
            return jwksReply.promise;
          }
          return Promise.resolve(
            shared.profileResponse(
              shared.userIdForAuthorization(shared.authorizationOf(init)),
            ),
          );
        },
      );

      const pair = await shared.bootOnB();
      const bProjection = shared.signedInSnapshot(
        "account-b-token",
        shared.PROFILE_B,
      );
      const bGeneration = pair.session.beginCredentialSet(bProjection);
      if (!pair.session.setVerified(bProjection, bGeneration)) {
        throw new Error("main did not accept the committed B fixture");
      }
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      const cancelStarted = Promise.withResolvers<void>();
      const restoreCommitted =
        Promise.withResolvers<shared.AccountCredentialDeletion>();
      const releaseCancelReply = Promise.withResolvers<void>();
      const cancelPending = pair.host.tokenStore.cancelPendingSignIn?.bind(
        pair.host.tokenStore,
      );
      if (cancelPending === undefined) {
        throw new Error("the token store has no pending-sign-in cancel path");
      }
      pair.file.gate.open = false;
      const restoreFile = pair.file.store.cancelPendingSignIn.bind(
        pair.file.store,
      );
      const releaseRestore = Promise.withResolvers<void>();
      pair.file.store.cancelPendingSignIn = async (accountId, pendingToken) => {
        cancelStarted.resolve();
        await releaseRestore.promise;
        const result = await restoreFile(accountId, pendingToken);
        restoreCommitted.resolve(result);
        return result;
      };
      pair.host.tokenStore.cancelPendingSignIn = async (
        accountId,
        pendingToken,
      ) => {
        const result = await cancelPending(accountId, pendingToken);
        await releaseCancelReply.promise;
        return result;
      };

      let pendingSignOut: Promise<boolean> | null = null;
      try {
        await shared.beginSignIn(pair.first, pair.host, accountAToken);
        await vi.waitFor(() => {
          expect(jwksRequests).toBeGreaterThan(0);
        });

        pendingSignOut = pair.first.service.signOut();
        await cancelStarted.promise;

        const siblingSet = pair.bus
          .api()
          .set(shared.signedInSnapshot(accountAToken, shared.PROFILE_A));
        expect(pair.bus.sets.at(-1)?.token).toBe(accountAToken);
        releaseRestore.resolve();
        await expect(restoreCommitted.promise).resolves.toMatchObject({
          kind: "kept",
          credentials: {
            token: "account-b-token",
            refreshToken: "account-b-token-refresh",
            user: shared.ACCOUNT_B,
          },
        });
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-b-token",
          refreshToken: "account-b-token-refresh",
          user: shared.ACCOUNT_B,
        });

        jwksReply.resolve(jwksResponse([signingKey.publicJwk]));
        await expect(siblingSet).resolves.toMatchObject({
          outcome: "superseded",
        });
        await shared.waitInflight(pair.bus);
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-b-token");
          expect(shared.windowFace(pair.first).userId).toBe("user-2");
          expect(shared.windowFace(pair.second).userId).toBe("user-2");
        });
        releaseCancelReply.resolve();
        await expect(pendingSignOut).resolves.toBe(false);

        expect(await pair.file.store.get()).toMatchObject({
          token: "account-b-token",
          refreshToken: "account-b-token-refresh",
          user: shared.ACCOUNT_B,
        });
        expect(pair.session.get().token).toBe("account-b-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-2");
        expect(shared.trayUserId(pair.session)).toBe("user-2");
        expect(shared.windowFace(pair.first).userId).toBe("user-2");
        expect(shared.windowFace(pair.second).userId).toBe("user-2");
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-2"),
        ).toEqual(shared.surfacePick("saved-b"));
      } finally {
        jwksReply.resolve(jwksResponse([signingKey.publicJwk]));
        releaseCancelReply.resolve();
        if (pendingSignOut !== null) await pendingSignOut.catch(() => false);
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3. a queued A1 removal renews committed A2 and rejects the old admission",
    async () => {
      const observed = await shared.runQueuedRetirement();
      expect(observed.surface).toBeNull();
      expect(observed.reloadedSurface).toBeNull();
      expect(observed.admissionId).toBeGreaterThan(observed.admittedId);
      expect(observed.sessionStatus).toBe("signed-in");
      expect(observed.sessionUserId).toBe("user-1");
      expect(observed.sessionToken).toBe("account-a2-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4. an outside delete after a provisional A boot retires A without a window predecessor",
    async () => {
      const pair = await shared.bootProvisionalA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const changed = shared.nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await changed;
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first).status).toBe("signed-out");
        });
        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().profile).toBeNull();
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(shared.trayUserId(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each([
    ["watch", false],
    ["watch followed by an explicit read", true],
  ] as const)(
    "retires A when malformed credentials seen by %s are then removed",
    async (_observation, readAgain) => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const credentialPath = cliCredentialsPath(pair.file.environment);
      try {
        pair.file.gate.open = false;
        const malformedRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, "{", "utf8");
        await expect(malformedRead).resolves.toMatchObject({ present: false });
        if (readAgain) {
          await expect(pair.file.store.get()).rejects.toThrow(
            "credentials file is unavailable",
          );
        }
        expect(pair.session.get().token).toBe("account-a-token");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);

        const missingRead = shared.nextCredentialStoreChange(pair.file.store);
        await unlink(credentialPath);
        await expect(missingRead).resolves.toMatchObject({ present: false });
        await vi.waitFor(
          () => {
            expect(pair.session.get().status).toBe("signed-out");
          },
          { timeout: 1_000 },
        );
        expect(shared.windowFace(pair.first).status).toBe("signed-out");
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(shared.trayUserId(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "preserves A when valid credentials are restored after a malformed read",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const credentialPath = cliCredentialsPath(pair.file.environment);
      const stagingKey = shared.stage("user-1", "staged-a");
      try {
        pair.file.gate.open = false;
        const validBytes = await readFile(credentialPath);
        const malformedRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, "{", "utf8");
        await expect(malformedRead).resolves.toMatchObject({ present: false });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);

        const restoredRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, validBytes);
        await expect(restoredRead).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(shared.windowFace(pair.first).userId).toBe("user-1");
        expect(shared.windowFace(pair.second).userId).toBe("user-1");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(localStorage.getItem(stagingKey)).toBe("staged-a");
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4c. a quarantined A credential is unavailable but does not retire A",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const credentialPath = cliCredentialsPath(pair.file.environment);
        const bytes = await readFile(credentialPath, "utf8");
        await writeFile(
          `${credentialPath}.quarantine.json`,
          JSON.stringify({
            tokenDigests: [
              createHash("sha256")
                .update("account-a-token", "utf8")
                .digest("hex"),
            ],
          }),
          "utf8",
        );
        const observed = shared.nextCredentialChange(pair.file.store);
        await writeFile(credentialPath, bytes, "utf8");
        await observed;

        await expect(pair.file.store.get()).rejects.toThrow(
          "credentials file is unavailable",
        );
        await pair.main.flush();
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );
        expect(pair.session.get().status).toBe("signed-in");
        expect(pair.session.get().token).toBe("account-a-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4d. a queued A1 retirement cannot restore staging after A2's relayed attempt ends",
    async () => {
      const hold: shared.WriteHold = { left: 0, held: 0, release: null };
      const pair = await shared.bootPair(
        "account-a1-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false, serviceFs: shared.holdingFs(hold) },
      );
      const initial = shared.signedInSnapshot(
        "account-a1-token",
        shared.PROFILE_A,
      );
      const initialGeneration = pair.session.beginCredentialSet(initial);
      if (!pair.session.setVerified(initial, initialGeneration)) {
        throw new Error("main did not accept the committed A1 fixture");
      }
      const stagingKey = worktreeIntentStagingKey("user-1");
      const expectNoStagedIntents = (): void => {
        const raw = localStorage.getItem(stagingKey);
        if (raw === null) return;
        const saved: unknown = JSON.parse(raw);
        expect(
          shared.objectField(shared.objectField(saved, "state"), "intentByKey"),
        ).toEqual({});
      };
      shared.stageMounted(pair.first, "/old-a1-staging");
      shared.stageMounted(pair.second, "/old-a1-staging");
      await vi.waitFor(() => {
        expect(shared.mountedStaging(pair.first)).not.toBeNull();
        expect(shared.mountedStaging(pair.second)).not.toBeNull();
        expect(localStorage.getItem(stagingKey)).not.toBeNull();
      });
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, true);
      let blockingWrite: Promise<unknown> | null = null;
      try {
        pair.file.gate.open = false;
        hold.left = 1;
        await pair.main.service.setItem({
          requestId: "hold-a1-retirement-lane",
          id: { key: shared.SURFACE, accountId: "user-1" },
          value: {
            version: 1,
            state: { selections: { surface: "held-a1-write" } },
          },
        });
        blockingWrite = pair.main.service.flush();
        await vi.waitFor(() => {
          expect(hold.held).toBe(1);
        });

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreDeleteIfAccount,
            "user-1",
          ),
        ).resolves.toMatchObject({
          kind: "deleted",
          accountId: "user-1",
          token: "account-a1-token",
        });

        await vi.waitFor(() => {
          expect(localStorage.getItem(stagingKey)).toBeNull();
          expect(shared.mountedStaging(pair.first)).toBeNull();
          expect(shared.mountedStaging(pair.second)).toBeNull();
        });

        const signingKey = createSigningKey("round-six-a2", "bearer");
        const accountA2Token = signingKey.sign(
          userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
        );
        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch =
          shared.installMainBearerFetch(signingKey);
        await shared.signInAs(pair.first, pair.host, accountA2Token);
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe(accountA2Token);
          expect(shared.browserPrincipal(pair.session)).toBe("user-1");
          expect(shared.windowFace(pair.first).userId).toBe("user-1");
          expect(shared.windowFace(pair.second).userId).toBe("user-1");
        });

        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch = shared.installDeviceFlowFetch();
        const started = await mainIpc.invoke(RunnerHostInvoke.deviceFlowStart);
        const attemptId = shared.objectField(started, "attemptId");
        if (typeof attemptId !== "string") {
          throw new Error("deviceFlowStart did not return its attempt id");
        }
        expect(pair.session.getProjection().attempt).toEqual({
          ownerWindowId: "window-1",
          attemptId,
        });
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first).status).toBe("signing-in");
          expect(shared.windowFace(pair.second).status).toBe("signing-in");
        });
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();

        shared.releaseHold(hold);
        await blockingWrite;
        await pair.main.flush();
        await vi.waitFor(async () => {
          expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
          expectNoStagedIntents();
          expect(shared.mountedStaging(pair.first)).toBeNull();
          expect(shared.mountedStaging(pair.second)).toBeNull();
        });
        expect(pair.session.get().token).toBe(accountA2Token);
        expect(shared.windowFace(pair.first).status).toBe("signing-in");
        expect(shared.windowFace(pair.second).status).toBe("signing-in");

        await mainIpc.invoke(RunnerHostInvoke.deviceFlowCancel, attemptId);
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first)).toEqual({
            status: "signed-in",
            userId: "user-1",
          });
          expect(shared.windowFace(pair.second)).toEqual({
            status: "signed-in",
            userId: "user-1",
          });
        });
        expect(pair.session.get().token).toBe(accountA2Token);
        expectNoStagedIntents();
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();
      } finally {
        if (hold.held > 0) shared.releaseHold(hold);
        await blockingWrite?.catch(() => undefined);
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
