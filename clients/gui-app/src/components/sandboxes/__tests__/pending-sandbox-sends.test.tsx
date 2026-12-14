import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
// Load the shared boundary mocks before importing the components under test.
import {
  toastSpies,
  sessionBridge,
  handoffHold,
  SANDBOX_HOST,
  SANDBOX_ID,
  PERSONAL_ENVIRONMENT_ID,
  SEND_ID,
  SURFACE,
  OCCUPIED_NEW_CHAT_CONTENT,
  NO_AGENT_SENTENCE,
  type HostAnswers,
  mocks,
  NEW_TARGET,
  RESUME_TARGET,
  START_TARGET,
  TEAM_TARGET,
  answerHost,
  answerSandboxRows,
  notifyAnswerListeners,
  CODEX_DOWNLOADING,
  CODEX_READY,
  CODEX_UNAVAILABLE,
  CODEX_SETUP_FAILED,
  CODEX_MISSING_FROM_HOST,
  TRAYCER_OFF,
  PANE,
  FORK_REQUEST,
  SEND_BY_KIND,
  SEEDED,
  seed,
  RUNNER_HOST,
  mount,
  mountInChat,
  waitForCreateChats,
  createChatCalls,
  composerStages,
  expectOnlyTheRecordWritten,
  listAnswers,
  deferred,
  resolvePendingCreate,
  installImmediateExclusiveLocks,
  expectSendRecovered,
  CREDITS_REFUSED,
  flattenKeys,
  sendOf,
  reloadPendingSandboxStores,
  userSignedIn,
} from "./pending-sandbox-send-fixture";
// After the fixture, whose `sonner` mock this reads.
import { toast } from "sonner";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { harness } from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { providerProfile } from "@/components/chat/fallback/__tests__/fallback-fixtures";

import {
  createMessageSessionHarness,
  type MessageSessionHarness,
} from "./message-session-harness";

import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { CHAT_NOT_CHECKED_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_POWERS_NOTICE,
  chatPowersNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  OLDER_TASK_COMPUTER_NOTICE,
  OlderComputerError,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";
import { AGENT_CHAT_NOTICE } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { untilClockless } from "@/__tests__/until-clockless";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  foldAnnotationCards,
  HANDOFF_IMAGE_RESOLUTION_TIMEOUT_MS,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { useBoundSandboxSend } from "@/hooks/sandboxes/use-bound-sandbox-send";
import type { RestingChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";

import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";

import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";

import { RunnerHostContext } from "@/providers/runner-host-context";

import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  harnessRow,
  opencodeProviderRow,
  pendingSend,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  confirmPendingSandboxSendEpic,
  handPendingSandboxSend,
  returnPendingSandboxSend,
  returnPendingSandboxSendToDraft,
  pendingSandboxRecoveryDraftId,
} from "@/lib/sandboxes/pending-sandbox-send";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

import { useAuthStore } from "@/stores/auth/auth-store";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { FloorEnforcingMessenger } from "@/hooks/config/__tests__/floor-enforcing-messenger";
import * as epicChatMutations from "@/hooks/epic/use-epic-chat-mutations";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  handoffOwnerLive,
  handOverStagedSandbox,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxFailure,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  readNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftImageHashes,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { v4 as uuidv4 } from "uuid";
import { StoppedSandboxSendReceipts } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import { returnPendingSandboxMessage } from "@/lib/sandboxes/pending-sandbox-send";
import { setMobileApp } from "@/lib/mobile-app";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import type { TabActivationIntent } from "@/lib/tab-navigation";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

import {
  composerSurfaceKey,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";

import { persistKey, STORE_KEYS } from "@/lib/persist";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import { recordMapStorageKey } from "@/lib/persist/keys";

import {
  PendingSandboxSendsDriver,
  SandboxReadyLineForChat,
} from "../pending-sandbox-sends";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";

import { stagedRunActive } from "@/lib/sandboxes/staged-sandbox-run";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";

import {
  requestPaneOpenerFocus,
  resetPaneOpenerFocusForTests,
} from "@/lib/canvas/focus-pane-opener";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  BASE_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

describe("the empty task canvas while its first sandbox send waits", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
    useEpicCanvasStore
      .getState()
      .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  });

  afterEach(() => {
    resetPaneOpenerFocusForTests();
    useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  });

  function mountCanvas(drive: boolean) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    return render(
      <QueryClientProvider client={client}>
        {drive ? <PendingSandboxSendsDriver /> : null}
        <TileCanvas epicId="epic-1" tabId="tab-1" />
      </QueryClientProvider>,
    );
  }

  function projectChat(chatId: string): void {
    const store = useEpicCanvasStore.getState();
    store.ensureEmptyPaneInTab("tab-1");
    const root = useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root;
    if (root?.kind !== "pane") throw new Error("expected the task's pane");
    const chat: EpicCanvasTileRef = makeOpenableNodeRef({
      type: "chat",
      id: chatId,
      instanceId: `sandbox-chat-${chatId}`,
      name: "Sandbox chat",
      hostId: SANDBOX_HOST,
    });
    store.openTileInPane("tab-1", root.id, chat, {
      mode: "permanent",
      index: null,
    });
  }

  it.each([
    ["resuming", RESUME_TARGET],
    ["starting", START_TARGET],
    ["creating", NEW_TARGET],
  ] as const)(
    "shows only the pending send on a %s sandbox",
    async (_name, target) => {
      seed({ ...SEEDED, target, phase: "creating", created: false });
      mountCanvas(false);

      expect(await screen.findByTestId("sandbox-setup-line")).toBeDefined();
      expect(screen.getByText("fix the login bug")).toBeDefined();
      expect(
        screen.queryByRole("combobox", { name: "Open into pane" }),
      ).toBeNull();
    },
  );

  it.each(["throws", "drops"] as const)(
    "keeps the queued new chat when the composer %s its draft write during Cancel",
    async (mode) => {
      onTestFinished(installImmediateExclusiveLocks());
      seed({ ...SEEDED, target: RESUME_TARGET, phase: "creating" });
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "failed", code: "wake", step: "booting" },
      });
      mountCanvas(false);
      const cancel = await screen.findByRole("button", {
        name: "Cancel the message",
      });
      const write = localStorage.setItem.bind(localStorage);
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name !== persistKey(STORE_KEYS.newConversationDraft))
            write(name, value);
          else if (mode === "throws")
            throw new DOMException("full", "QuotaExceededError");
        });
      try {
        fireEvent.click(cancel);
        expect(
          await screen.findAllByText(
            "Couldn't return your message. It is still kept here.",
          ),
        ).toHaveLength(1);
        // The composer never took a copy while the message stays queued.
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
            ?.content ?? null,
        ).toBeNull();
      } finally {
        spy.mockRestore();
      }
      await reloadPendingSandboxStores();
      expect(usePendingSandboxSendStore.getState().sends[SEND_ID]?.text).toBe(
        "fix the login bug",
      );
      expect(createChatCalls()).toEqual([]);

      // With working storage the same Cancel returns exactly one copy.
      mountCanvas(false);
      fireEvent.click(
        await screen.findByRole("button", { name: "Cancel the message" }),
      );
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      const returned = JSON.stringify(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content ?? null,
      );
      expect(returned.split("fix the login bug")).toHaveLength(2);
    },
  );

  it("returns the picker after cancelling the message with the pane still empty", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        phase: "creating",
      });
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "unconfirmed" },
      });
      mountCanvas(false);
      expect(
        screen.queryByRole("combobox", { name: "Open into pane" }),
      ).toBeNull();
      const cancel = await screen.findByRole("button", {
        name: "Cancel the message",
      });
      await waitFor(() => expect(cancel).not.toHaveProperty("disabled", true));
      fireEvent.click(cancel);

      expect(
        await screen.findByRole("combobox", { name: "Open into pane" }),
      ).toBeDefined();
      expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
    } finally {
      restoreLocks();
    }
  });

  it("returns the picker when sandbox creation is refused", async () => {
    seed({ ...SEEDED, phase: "creating", created: false });
    const creation = deferred<SandboxCreateFetchResult>();
    mocks.createSandbox.mockReturnValue(creation.promise);
    mountCanvas(true);
    const pickerWhilePending = screen.queryByRole("combobox", {
      name: "Open into pane",
    });

    act(() =>
      creation.resolve({
        kind: "refused",
        status: 402,
        code: "insufficient_credit",
        reason: null,
        shortfallMc: 120,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: "refused",
      }),
    );

    expect(await screen.findByTestId("sandbox-refusal-line")).toBeDefined();
    expect(pickerWhilePending).toBeNull();
    expect(
      await screen.findByRole("combobox", { name: "Open into pane" }),
    ).toBeDefined();
    expect(screen.getByText("fix the login bug")).toBeDefined();
  });

  it("returns the picker after a terminal failure with no chat", async () => {
    seed({ ...SEEDED, phase: "creating" });
    mountCanvas(false);
    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();

    act(() =>
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "failed", code: "boot-failed", step: "booting" },
      }),
    );

    expect(
      await screen.findByRole("combobox", { name: "Open into pane" }),
    ).toBeDefined();
  });

  it("shows the chat after delivery", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mountCanvas(true);
    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();

    answerHost(SANDBOX_HOST, CODEX_READY);
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].delivery,
      ).not.toBeNull();
    });
    const delivery =
      usePendingSandboxSendStore.getState().sends[SEND_ID].delivery;
    if (delivery === null) throw new Error("expected the delivered chat");
    act(() => projectChat(delivery.chatId));

    expect(screen.getByTestId("canvas-chat").textContent).toBe(delivery.chatId);
    expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();
  });

  it("keeps the picker unmounted after rehydrating a pending send and reconnecting", async () => {
    seed({ ...SEEDED, target: RESUME_TARGET, phase: "creating" });
    mountCanvas(false);
    await reloadPendingSandboxStores();
    mountCanvas(false);
    notifyAnswerListeners();

    expect(await screen.findByTestId("sandbox-setup-line")).toBeDefined();
    expect(screen.getByText("fix the login bug")).toBeDefined();
    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();
  });

  it("leaves another task's empty pane available while this task's send waits", async () => {
    seed({ ...SEEDED, send: { epicId: "other-task" }, phase: "creating" });
    mountCanvas(false);

    expect(
      await screen.findByRole("combobox", { name: "Open into pane" }),
    ).toBeDefined();
    expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
  });

  it("does not register a picker that can take focus from the composer", () => {
    seed({ ...SEEDED, phase: "creating" });
    render(<textarea aria-label="Composer" />);
    const composer = screen.getByRole("textbox", { name: "Composer" });
    composer.focus();
    mountCanvas(false);
    const root = useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root;
    if (root?.kind !== "pane") throw new Error("expected the task's pane");
    requestPaneOpenerFocus("tab-1", root.id);

    expect(document.activeElement).toBe(composer);
    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();
  });

  it("treats a saved blank tab as empty while the first send waits", () => {
    seed({ ...SEEDED, phase: "creating" });
    const store = useEpicCanvasStore.getState();
    store.ensureEmptyPaneInTab("tab-1");
    const root = useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root;
    if (root?.kind !== "pane") throw new Error("expected the task's pane");
    store.openTileInPane("tab-1", root.id, makeBlankTileRef(), {
      mode: "permanent",
      index: null,
    });
    mountCanvas(false);

    expect(
      screen.queryByRole("combobox", { name: "Open into pane" }),
    ).toBeNull();
  });

  it("suppresses only the pane explicitly named by the send", () => {
    useEpicCanvasStore.getState().ensureEmptyPaneInTab("tab-1");
    const root = useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root;
    if (root?.kind !== "pane") throw new Error("expected the task's pane");
    seed({
      ...SEEDED,
      phase: "creating",
      send: {
        request: {
          kind: "chat",
          parentId: null,
          placement: {
            kind: "tab",
            paneId: root.id,
            index: null,
          },
        },
      },
    });
    const task = mountCanvas(false);
    const otherPane = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-1"
        groupId="other-pane"
        active={false}
      />,
    );

    expect(within(task.container).queryByRole("combobox")).toBeNull();
    expect(
      within(otherPane.container).getByRole("combobox", {
        name: "Open into pane",
      }),
    ).toBeDefined();
  });

  it.each(["unconfirmed", "held-stop", "uncertain-dispatch"] as const)(
    "keeps the picker suppressed for a %s outcome that is not definite",
    async (outcome) => {
      seed({ ...SEEDED, send: { stopRequested: outcome === "held-stop" } });
      if (outcome === "uncertain-dispatch") {
        answerHost(SANDBOX_HOST, CODEX_READY);
        mocks.createChatError = new Error("connection lost");
      } else {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure:
            outcome === "unconfirmed"
              ? { kind: "unconfirmed" }
              : { kind: "settings", code: "pending-send-stop" },
        });
      }
      mountCanvas(outcome === "uncertain-dispatch");

      if (outcome === "uncertain-dispatch") {
        await waitFor(() =>
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch
              ?.status,
          ).toBe("uncertain"),
        );
      }
      expect(
        screen.queryByRole("combobox", { name: "Open into pane" }),
      ).toBeNull();
      expect(screen.getByText("fix the login bug")).toBeDefined();
    },
  );

  it("keeps an existing chat visible while another message waits", () => {
    seed({ ...SEEDED, phase: "creating" });
    projectChat("existing-chat");
    mountCanvas(false);

    expect(screen.getByTestId("canvas-chat").textContent).toBe("existing-chat");
  });
});

const FOLDED_PROFILE_ID = "folded-profile";
const CANONICAL_CODEX_PROFILE_ID = "codex-canonical";

function foldedProfileAnswers(ready: boolean): HostAnswers {
  const otherProfile = {
    ...providerProfile({
      profileId: "claude-canonical",
      kind: "managed",
      label: "Other provider",
      authenticated: true,
    }),
    aliases: [FOLDED_PROFILE_ID],
  };
  const selectedProfile = {
    ...providerProfile({
      profileId: CANONICAL_CODEX_PROFILE_ID,
      kind: "managed",
      label: "Selected account",
      authenticated: true,
    }),
    aliases: [FOLDED_PROFILE_ID],
  };
  return {
    harnesses: [harnessRow("codex", { available: ready })],
    providers: [
      {
        ...providerRow("claude-code", { status: "installed" }),
        profiles: [otherProfile],
      },
      {
        ...providerRow(
          "codex",
          ready
            ? { status: "installed" }
            : { status: "downloading", percent: 40 },
        ),
        profiles: [selectedProfile],
      },
    ],
  };
}

function createNamedDefaultToolbar(hostId: string, profileId: string) {
  const toolbar = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "staged-chat",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "codex",
        modelSlug: "",
        profileId: null,
      },
      reasoning: "high",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId,
    defaultsSignedOutAccount: true,
  });
  toolbar.getState().setCatalog({
    hostId,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    defaultsSignedOutAccount: true,
    harnesses: [
      harnessRow("codex", { available: true }),
      harnessRow("traycer", { enabled: true }),
    ],
    modelsHarnessId: "codex",
    modelsProfileId: null,
    models: [],
    modelsLoaded: false,
    modelsFailed: false,
    keepsUnavailablePick: false,
  });
  toolbar.getState().setDefaultAccount({
    hostId,
    harnessId: "codex",
    profileId,
  });
  return toolbar;
}

describe("a send waiting for the requested agent on its sandbox", () => {
  it("captures the named default over Terminal and resolves that account's model while provider rows are unread", async () => {
    const sourceHostId = "source-host";
    const profileId = "codex-named";
    const terminalModel = "terminal-account-model";
    const namedModel = "named-account-model";
    const toolbar = createNamedDefaultToolbar(sourceHostId, profileId);

    expect(toolbar.getState().values.selection.profileId).toBeNull();
    expect(toolbar.getState().selection.profileId).toBe(profileId);
    const toolbarAtSend = toolbar.getState();
    const capturedSettings = buildChatRunSettings({
      selection: toolbarAtSend.selection,
      permission: toolbarAtSend.permission,
      reasoning: toolbarAtSend.reasoning,
      serviceTier: toolbarAtSend.serviceTier,
      ultracode: toolbarAtSend.ultracode,
    });
    expect(capturedSettings).toEqual({
      ...PICKED_SETTINGS,
      model: "",
      profileId,
    });

    seed({ ...SEEDED, send: { settings: capturedSettings } });
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: terminalModel }]);
    mocks.modelsByHostProfile.set(
      SANDBOX_HOST,
      new Map([[profileId, [{ slug: namedModel }]]]),
    );
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: true }),
        harnessRow("traycer", { enabled: true }),
      ],
    });
    mount();

    await waitForCreateChats(1);
    const namedSettings = { ...capturedSettings, model: namedModel };
    expect(createChatCalls()[0]).toMatchObject({
      clientHostId: SANDBOX_HOST,
      input: {
        hostId: SANDBOX_HOST,
        settings: namedSettings,
        initialMessage: {
          content: MESSAGE_CONTENT,
          settings: namedSettings,
        },
      },
    });
    expect(
      mocks.modelReads.some(
        (read) => read.hostId === SANDBOX_HOST && read.profileId === profileId,
      ),
    ).toBe(true);
  });

  it("uses the harness default when only the captured account's model read errors and keeps that account in both create settings", async () => {
    const profileId = "codex-named";
    const sourceHostId = "source-host-named-model-error";
    const defaultModel = "harness-default-model";
    const toolbar = createNamedDefaultToolbar(sourceHostId, profileId);
    expect(toolbar.getState().values.selection.profileId).toBeNull();
    expect(toolbar.getState().selection.profileId).toBe(profileId);
    const toolbarAtSend = toolbar.getState();
    const capturedSettings = buildChatRunSettings({
      selection: toolbarAtSend.selection,
      permission: toolbarAtSend.permission,
      reasoning: toolbarAtSend.reasoning,
      serviceTier: toolbarAtSend.serviceTier,
      ultracode: toolbarAtSend.ultracode,
    });
    expect(capturedSettings).toMatchObject({ model: "", profileId });

    seed({ ...SEEDED, send: { settings: capturedSettings } });
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: defaultModel }]);
    mocks.modelReadErrorProfiles.set(SANDBOX_HOST, new Set([profileId]));
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: true }),
        harnessRow("traycer", { enabled: true }),
      ],
    });
    mount();

    await waitForCreateChats(1);
    const defaultSettings = { ...capturedSettings, model: defaultModel };
    expect(createChatCalls()[0]).toMatchObject({
      clientHostId: SANDBOX_HOST,
      input: {
        hostId: SANDBOX_HOST,
        settings: defaultSettings,
        initialMessage: {
          content: MESSAGE_CONTENT,
          settings: defaultSettings,
        },
      },
    });
    expect(
      mocks.modelRefetchRequests.some(
        (request) =>
          request.hostId === SANDBOX_HOST && request.profileId === profileId,
      ),
    ).toBe(true);
    expect(
      mocks.modelRefetchRequests.some(
        (request) =>
          request.hostId === SANDBOX_HOST && request.profileId === null,
      ),
    ).toBe(true);
  });

  it("keeps the selected provider's folded account on a pending sandbox send", async () => {
    const foldedProfileId = FOLDED_PROFILE_ID;
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, profileId: foldedProfileId } },
    });
    answerHost(SANDBOX_HOST, foldedProfileAnswers(false));
    mount();
    expect(createChatCalls()).toEqual([]);

    answerHost(SANDBOX_HOST, foldedProfileAnswers(true));

    await waitForCreateChats(1);
    expect(createChatCalls()[0]).toMatchObject({
      clientHostId: SANDBOX_HOST,
      input: {
        hostId: SANDBOX_HOST,
        settings: { ...PICKED_SETTINGS, profileId: foldedProfileId },
        initialMessage: {
          content: MESSAGE_CONTENT,
          settings: { ...PICKED_SETTINGS, profileId: foldedProfileId },
        },
      },
    });
  });

  it.each(["chat", "fork"] as const)(
    "waits for Traycer's Managed 2 engine before a %s, then creates on that exact line",
    async (kind) => {
      const create = deferred<CreateChatResponseV12>();
      mocks.createChatDeferred = create.promise;
      onTestFinished(() => resolvePendingCreate(create));
      seed({
        ...SEEDED,
        send: {
          ...SEND_BY_KIND[kind],
          settings: { ...PICKED_SETTINGS, harnessId: "traycer" },
        },
      });
      answerHost(SANDBOX_HOST, {
        harnesses: [harnessRow("traycer", {})],
        providers: [
          providerRow("traycer", { status: "installed" }),
          opencodeProviderRow({ status: "downloading", percent: 40 }, {}),
        ],
      });
      mount();

      expect(createChatCalls()).toEqual([]);
      expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
      expect(screen.queryByTestId("sandbox-ready-line")).toBeNull();
      expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();

      answerHost(SANDBOX_HOST, {
        harnesses: [harnessRow("traycer", {})],
        providers: [
          providerRow("traycer", { status: "installed" }),
          opencodeProviderRow({ status: "installed" }, {}),
        ],
      });

      await waitForCreateChats(1);
      expect(createChatCalls()[0]).toMatchObject({
        clientHostId: SANDBOX_HOST,
        input: { opencodeLine: 2, settings: { harnessId: "traycer" } },
      });
      render(
        <SandboxReadyLineForChat chatId={createChatCalls()[0].input.chatId} />,
      );
      expect(screen.queryByTestId("sandbox-ready-line")).toBeNull();
      await resolvePendingCreate(create);
      expect(await screen.findByTestId("sandbox-ready-line")).toBeDefined();
      expect(screen.queryByTestId("pending-sandbox-message")).toBeNull();
    },
  );

  it("refuses Traycer's failed Managed 2 setup even though Managed 1 is installed and its catalog is available", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, harnessId: "traycer" } },
    });
    answerHost(SANDBOX_HOST, {
      harnesses: [harnessRow("traycer", {})],
      providers: [
        providerRow("traycer", { status: "installed" }),
        opencodeProviderRow(
          {
            status: "error",
            reason: "disk-full",
            message: "ENOSPC",
            retryAtMs: null,
          },
          {},
        ),
      ],
    });
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
        kind: "agent-setup-failed",
      });
    });
    const failure = readStagedSandbox(SURFACE)?.failure;
    if (failure?.kind !== "agent-setup-failed")
      throw new Error("expected failed setup");
    expect(failure.detail).toContain("disk space");
    expect(createChatCalls()).toEqual([]);
  });

  it("is not delivered while the requested agent's pack downloads, shows no error, and goes out once, on the sandbox's own client, when it is ready", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    // Claude is ready, Codex is not: the message waits for Codex.
    expect(createChatCalls()).toEqual([]);
    expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: null,
    });

    answerHost(SANDBOX_HOST, CODEX_READY);

    await waitForCreateChats(1);
    const calls = createChatCalls();
    expect(calls[0].clientHostId).toBe(SANDBOX_HOST);
    expect(calls[0].input).toMatchObject({
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      workspaceMode: "folderless",
      settings: PICKED_SETTINGS,
      initialMessage: { content: MESSAGE_CONTENT },
    });
    // The message left the strip with its delivery.
    expect(screen.queryByTestId("pending-sandbox-message")).toBeNull();
  });

  it("keeps the message and sends no create when its durable dispatch claim cannot be written", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Reflect.deleteProperty(navigator, "locks");
    const sendRecordKey = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      SEND_ID,
    );
    const originalSetItem = localStorage.setItem.bind(localStorage);
    try {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      mount();
      await screen.findByTestId("sandbox-setup-line");

      const failedWrite = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (key === sendRecordKey) {
            throw new Error("quota exceeded");
          }
          originalSetItem.call(this, key, value);
        });
      try {
        answerHost(SANDBOX_HOST, CODEX_READY);

        await waitFor(() => {
          expect(failedWrite).toHaveBeenCalledWith(
            sendRecordKey,
            expect.any(String),
          );
        });
        expect(createChatCalls()).toEqual([]);
        expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
          "fix the login bug",
        );
        const sends = usePendingSandboxSendStore.getState().sends;
        if (!Object.hasOwn(sends, SEND_ID)) {
          throw new Error("expected the pending message to be retained");
        }
        expect(sends[SEND_ID]).toMatchObject({
          text: "fix the login bug",
          delivery: null,
        });
      } finally {
        failedWrite.mockRestore();
      }
    } finally {
      if (originalLocks === undefined) {
        Reflect.deleteProperty(navigator, "locks");
      } else {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });

  it("opens the agent in the pane its surface named, as an ordinary create does", async () => {
    seed({
      ...SEEDED,
      send: { request: { kind: "chat", parentId: null, placement: PANE } },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs),
    ).toMatchObject([{ epicId: "epic-1", placement: PANE }]);
  });

  it("waits while the requested agent's availability is still being probed, then delivers once it is available", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: false, availabilityPending: true }),
        harnessRow("claude", { available: true }),
      ],
      providers: [providerRow("codex", null), providerRow("claude-code", null)],
    });
    mount();

    expect(createChatCalls()).toEqual([]);
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();

    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: true }),
        harnessRow("claude", { available: true }),
      ],
      providers: [
        providerRow("codex", { status: "installed" }),
        providerRow("claude-code", null),
      ],
    });

    await waitForCreateChats(1);
  });

  it.each([
    ["a new sandbox", NEW_TARGET],
    ["a suspended sandbox", RESUME_TARGET],
    ["a stopped sandbox", START_TARGET],
  ] as const)(
    "runs the message on Codex · GPT-6.1-Sol · High for %s, though its catalog first shows Codex unavailable and Claude ready",
    async (_label, target) => {
      seed({ ...SEEDED, target });
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      mount();
      expect(createChatCalls()).toEqual([]);

      answerHost(SANDBOX_HOST, CODEX_READY);

      await waitForCreateChats(1);
      const calls = createChatCalls();
      expect(calls[0].input.settings).toMatchObject({
        harnessId: "codex",
        model: "gpt-6.1-sol",
        reasoningEffort: "high",
      });
    },
  );

  it("waits while the pack is preparing, then refuses with the sign-in sentence when the agent settles unauthenticated, delivering nothing", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    // Preparing: the message waits and nothing is refused.
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();

    // The install is done, but the agent is signed out: not available.
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: false, availabilityPending: false }),
        harnessRow("claude", { available: true }),
      ],
      providers: [
        providerRow("codex", { status: "installed" }),
        providerRow("claude-code", { status: "installed" }),
      ],
    });

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(within(line).getByText(NO_AGENT_SENTENCE)).toBeDefined();
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "no-provider",
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(createChatCalls()).toEqual([]);
  });

  it("refuses a Personal send whose agent cannot run there, uses no other agent, offers Choose a model, and links no Providers", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, harnessId: "traycer" } },
    });
    // Traycer is present but unavailable; another ready agent is not a fallback.
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("traycer", {
          available: false,
          availabilityPending: false,
        }),
        harnessRow("claude", { available: true }),
      ],
      providers: [providerRow("claude-code", null)],
    });
    mount();

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(
      within(line).getByText("Traycer Inference can't run on api-refactor."),
    ).toBeDefined();
    expect(createChatCalls()).toEqual([]);
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "no-provider",
    });
    // The message stays, pending.
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );

    expect(
      await within(line).findByRole("button", { name: "Choose a model" }),
    ).toBeDefined();
    expect(line.textContent).not.toContain("Providers");
  });

  it("says Use another host when the task's composer already stages a sandbox, and leaves that stage in place", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      const taskSurface = newConversationSurfaceKey("epic-1");
      useStagedSandboxStore.getState().stage(taskSurface, NEW_TARGET);
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_MISSING_FROM_HOST);
      mount();

      const line = await screen.findByTestId("sandbox-refusal-line");
      const action = await within(line).findByRole("button", {
        name: "Use another host",
      });
      expect(
        within(line).queryByRole("button", { name: "Use Task host" }),
      ).toBeNull();

      fireEvent.click(action);

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        { epicId: "epic-1" },
      );
      expect(readStagedSandbox(taskSurface)).toMatchObject({
        target: NEW_TARGET,
      });
    } finally {
      restoreLocks();
    }
  });

  it("keeps the Traycer picker remedy out of an occupied new-chat draft until it clears", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_MISSING_FROM_HOST);
      mount();

      const line = await screen.findByTestId("sandbox-refusal-line");
      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toEqual({
          kind: "no-provider",
        });
        expect(
          within(line).getByRole("button", { name: "Use Task host" }),
        ).toBeDefined();
      });
      expect(within(line).getByText(NO_AGENT_SENTENCE)).toBeDefined();
      expect(
        within(line).getByRole("button", { name: "Choose a model" }),
      ).toBeDefined();
      expect(
        within(line).getByRole("button", { name: "Open terminal instead" }),
      ).toBeDefined();
      expect(createChatCalls()).toEqual([]);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
        "fix the login bug",
      );

      act(() => {
        useNewConversationModalStore
          .getState()
          .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
        useNewConversationModalStore
          .getState()
          .setSelection("epic-1", { from: 1, to: 1 });
      });
      await waitFor(() => {
        expect(
          within(line).queryByRole("button", { name: "Choose a model" }),
        ).toBeNull();
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: OCCUPIED_NEW_CHAT_CONTENT });
      const openTerminalButton = within(line).getByRole("button", {
        name: "Open terminal instead",
      });
      expect(
        openTerminalButton instanceof HTMLButtonElement &&
          openTerminalButton.disabled,
      ).toBe(false);
      const chooseAnotherHostButton = within(line).getByRole("button", {
        name: "Use Start host",
      });
      expect(
        chooseAnotherHostButton instanceof HTMLButtonElement &&
          chooseAnotherHostButton.disabled,
      ).toBe(false);

      act(() => {
        useNewConversationModalStore.getState().clearDraft("epic-1", null);
        useNewConversationModalStore
          .getState()
          .setSelection("epic-1", { from: 1, to: 1 });
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: null, selection: { from: 1, to: 1 } });
      await within(line).findByRole("button", { name: "Choose a model" });

      fireEvent.click(
        within(line).getByRole("button", { name: "Choose a model" }),
      );

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        {
          epicId: "epic-1",
          modelPickerHarnessId: "traycer",
        },
      );
    } finally {
      restoreLocks();
    }
  });

  it.each([
    ["no-provider", CODEX_UNAVAILABLE, { kind: "no-provider" }],
    ["harness absent", CODEX_MISSING_FROM_HOST, { kind: "no-provider" }],
    [
      "offered but off",
      {
        harnesses: [harnessRow("codex", { enabled: false, available: false })],
        providers: [{ ...providerRow("codex", null), enabled: false }],
      },
      { kind: "no-provider" },
    ],
    ["failed install", CODEX_SETUP_FAILED, { kind: "agent-setup-failed" }],
  ] as const satisfies ReadonlyArray<
    readonly [string, HostAnswers, Partial<StagedSandboxFailure>]
  >)(
    "keeps a %s message and its remedy without waking when its sandbox suspends",
    async (_label, answers, failure) => {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, answers);
      const view = mount();
      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject(failure);
      });

      // A fresh idle suspension reaches the root driver even with no task open.
      view.unmount();
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "suspended",
          }),
        ],
        Date.now() + 120_000,
      );
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      render(
        <QueryClientProvider client={client}>
          <PendingSandboxSendsDriver />
        </QueryClientProvider>,
      );

      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "handoff",
        failure,
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toMatchObject({
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        delivery: null,
      });
    },
  );

  it("brings the message back and wakes nothing when the sandbox rests while a pack installs", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();

    const awake = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([awake]));
    answerSandboxRows([{ ...awake, state: "suspended" }], Date.now() + 120_000);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT });
  });

  it("delivers the requested agent after its Personal provider is repaired, without a manual retry or a second sandbox", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_UNAVAILABLE);
    mount();

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "no-provider",
    });
    expect(within(line).getByText(NO_AGENT_SENTENCE)).toBeDefined();

    answerHost(SANDBOX_HOST, CODEX_READY);

    await waitForCreateChats(1);
    expect(createChatCalls()[0].input.settings?.harnessId).toBe("codex");
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  it("delivers the requested agent after its failed setup is repaired", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_SETUP_FAILED);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
        kind: "agent-setup-failed",
      });
    });
    expect(createChatCalls()).toEqual([]);

    answerHost(SANDBOX_HOST, CODEX_READY);

    await waitForCreateChats(1);
    expect(createChatCalls()[0].input.settings?.harnessId).toBe("codex");
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  // Traycer Inference is that sandbox's own switch, so the line names the
  // sandbox, not its configuration, and no Settings page reaches it.
  describe("on a woken sandbox whose own Traycer Inference is off", () => {
    it.each([
      ["Personal's", NEW_TARGET],
      ["a team's", TEAM_TARGET],
    ] as const)(
      "on %s sandbox, names its switch, offers Choose a model, links no Providers, and delivers nothing",
      async (_label, target) => {
        onTestFinished(installImmediateExclusiveLocks());
        seed({
          ...SEEDED,
          target,
          send: { settings: { ...PICKED_SETTINGS, harnessId: "traycer" } },
        });
        answerHost(SANDBOX_HOST, TRAYCER_OFF);
        mount();

        const line = await screen.findByTestId("sandbox-refusal-line");
        expect(
          within(line).getByText("Traycer Inference is off on api-refactor."),
        ).toBeDefined();
        expect(
          await within(line).findByRole("button", { name: "Choose a model" }),
        ).toBeDefined();
        expect(line.textContent).not.toContain("Providers");
        expect(readStagedSandbox(SURFACE)?.failure).toEqual({
          kind: "traycer-off",
        });
        expect(createChatCalls()).toEqual([]);
      },
    );
  });

  it("refuses an agent whose install failed with the host's sentence, offers Open terminal instead and no sign-in, and opens a terminal on the sandbox", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, {
      harnesses: [harnessRow("codex", { available: false })],
      providers: [
        providerRow("codex", {
          status: "error",
          reason: "disk-full",
          message: "ENOSPC",
          retryAtMs: null,
        }),
      ],
    });
    mount();

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(line.textContent).toContain("disk space");
    expect(line.textContent).not.toContain("Sign in");
    expect(
      within(line).queryByRole("button", { name: /Providers/ }),
    ).toBeNull();
    expect(createChatCalls()).toEqual([]);

    fireEvent.click(
      within(line).getByRole("button", { name: "Open terminal instead" }),
    );

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[1]).toBe("user");
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(
      SANDBOX_HOST,
    );
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(SEND_ID);
  });

  it("shows the setup line above the pending message, and the line opens to its steps", () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    const line = screen.getByTestId("sandbox-setup-line");
    const message = screen.getByTestId("pending-sandbox-message");
    expect(
      line.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(message.textContent).toBe("fix the login bug");

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

    expect(screen.getByTestId("sandbox-setup-step-creating")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-step-booting")).toBeDefined();
    // Applying is a step only while the host reports its setup applying.
    expect(screen.queryByTestId("sandbox-setup-step-applying")).toBeNull();
    expect(
      screen.getByTestId("sandbox-setup-step-delivering").textContent,
    ).toContain("Delivering your message");
  });

  it("opens a terminal on the staged sandbox once it is up, sends no agent, and ends the send", async () => {
    seed({
      ...SEEDED,
      send: { request: { kind: "terminal" }, text: "" },
      phase: "creating",
      created: true,
    });
    const ready = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
    });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [ready];
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));
    mount();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(
      SANDBOX_HOST,
    );
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(SEND_ID);
    expect(createChatCalls()).toEqual([]);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SURFACE)).toBeNull();
    // The create it joined was the one already made.
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });
});

describe("a sandbox setup Fix file", () => {
  /**
   * The Fix file's preparation takes two steps on real time, which the fake
   * clock that waitFor advances cannot hurry: WebCrypto hashes the log on
   * Node's thread pool, and jsdom's FileReader encodes it in setImmediate
   * tasks. waitFor spends its 1 s of fake time in a few real milliseconds, so
   * on a loaded runner the digest outlasted it. Each step is recorded here so
   * the case awaits it instead of racing it.
   */
  function recordRealTimeSteps(): Array<Promise<unknown>> {
    const steps: Array<Promise<unknown>> = [];
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const digestSpy = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementation((algorithm, data) => {
        const answer = digest(algorithm, data);
        steps.push(answer);
        return answer;
      });
    const Reader = globalThis.FileReader;
    globalThis.FileReader = class extends Reader {
      override readAsDataURL(blob: Blob): void {
        steps.push(
          new Promise((resolve) => {
            this.addEventListener("loadend", resolve, { once: true });
          }),
        );
        super.readAsDataURL(blob);
      }
    };
    onTestFinished(() => {
      digestSpy.mockRestore();
      globalThis.FileReader = Reader;
    });
    return steps;
  }

  it.each(["rehydrated", "removed", "changed bytes", "refused put"] as const)(
    "handles a %s file before the receiving sandbox's first turn",
    async (scenario) => {
      const source = {
        environmentId: "env-acme",
        versionId: "approved-version",
        buildId: "failed-build",
        nodeId: "fix-file",
      };
      const log = "make test\ninstallation failed 🐙\n";
      const text = `${JSON.stringify({ versionId: source.versionId, buildId: source.buildId, log: "end" })}\n\n${log}`;
      const bytes = new TextEncoder().encode(text);
      const hash = await landingImageStore.sha256Hex(bytes);
      const withFile = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "The build of this environment's setup failed. Fix it.",
              },
              {
                type: "fileAttachment",
                attrs: {
                  id: source.nodeId,
                  hash,
                  fileName: "build-log.txt",
                  mediaType: "text/plain",
                  size: bytes.length,
                  uploadState: null,
                },
              },
            ],
          },
        ],
      };
      const content = scenario === "removed" ? MESSAGE_CONTENT : withFile;
      seed({ ...SEEDED, send: { sandboxSetupFixFile: source, content } });
      if (scenario === "rehydrated") await reloadPendingSandboxStores();
      mocks.rejectFilePut = scenario === "refused put";
      mocks.readSetupLog.mockResolvedValue({
        kind: "ok",
        value: {
          text:
            scenario === "changed bytes" ? log.replace("make", "fake") : log,
          before: null,
          detail: null,
        },
      });
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 2 },
        "drafts.putBlob": { major: 1, minor: 2 },
      });
      answerHost(SANDBOX_HOST, CODEX_READY);
      const realTimeSteps = recordRealTimeSteps();
      mount();
      // A removed chip reads nothing; a changed one is hashed and refused; one
      // that is uploaded is hashed and then encoded, before the outcome.
      const stepCounts = {
        removed: 0,
        "changed bytes": 1,
        rehydrated: 2,
        "refused put": 2,
      };
      const stepCount = stepCounts[scenario];
      for (let step = 0; step < stepCount; step += 1) {
        await waitFor(() => expect(realTimeSteps.length).toBeGreaterThan(step));
        await act(async () => {
          await realTimeSteps[step];
        });
      }

      const expectedPut = {
        hostId: SANDBOX_HOST,
        request: {
          kind: "file",
          fileName: "build-log.txt",
          mediaType: "text/plain",
          sha256: hash,
          bytesBase64: Buffer.from(bytes).toString("base64"),
        },
      };
      if (scenario === "changed bytes" || scenario === "refused put") {
        await waitFor(() =>
          expect(readStagedSandbox(SURFACE)?.failure).toEqual({
            kind: "not-sent",
          }),
        );
        expect(createChatCalls()).toEqual([]);
        expect(mocks.filePuts).toEqual(
          scenario === "refused put" ? [expectedPut] : [],
        );
        expect(mocks.readSetupLog).toHaveBeenCalledWith(
          source.environmentId,
          source.buildId,
          null,
        );
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toMatchObject({
          content: withFile,
          sandboxSetupFixFile: source,
          delivery: null,
        });
        return;
      }
      await waitForCreateChats(1);
      expect(createChatCalls()).toMatchObject([
        { clientHostId: SANDBOX_HOST, input: { initialMessage: { content } } },
      ]);
      if (scenario === "removed") {
        expect(mocks.readSetupLog).not.toHaveBeenCalled();
        expect(mocks.wire).toEqual(["epic.createChat"]);
      } else {
        expect(mocks.readSetupLog).toHaveBeenCalledWith(
          source.environmentId,
          source.buildId,
          null,
        );
        expect(mocks.filePuts).toEqual([expectedPut]);
        expect(mocks.wire).toEqual([
          `drafts.putBlob:${hash}`,
          "epic.createChat",
        ]);
      }
    },
  );
});

describe("a send that survives a reload", () => {
  /** The two persisted stores as a reload finds them. */
  async function reload(): Promise<void> {
    await reloadPendingSandboxStores();
  }

  it("takes up a create that was answered without making a second sandbox, shows the line again, and delivers once", async () => {
    seed({ ...SEEDED, phase: "creating", created: true });
    const clientRequestId = readStagedSandbox(SURFACE)?.clientRequestId;
    mocks.listSandboxes.mockResolvedValue(
      listAnswers([
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "awake",
          guestConfigured: true,
        }),
      ]),
    );
    answerHost(SANDBOX_HOST, CODEX_READY);

    await reload();
    mount();

    expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );
    await waitFor(() => {
      expect(createChatCalls()).toHaveLength(1);
    });
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(createChatCalls()[0].clientHostId).toBe(SANDBOX_HOST);
    expect(clientRequestId).toBeDefined();
  });

  it("resumes a team's requested agent after rehydrating the provider refusal, without creating another sandbox or chat", async () => {
    seed({ ...SEEDED, target: TEAM_TARGET });
    answerHost(SANDBOX_HOST, CODEX_UNAVAILABLE);
    mount();

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "no-provider",
    });
    expect(within(line).getByText(NO_AGENT_SENTENCE)).toBeDefined();

    await reload();
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "no-provider",
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    expect(createChatCalls()[0].input.settings?.harnessId).toBe("codex");
    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  it("restores a saved Applying step as woken, so only the host's report says Applying", async () => {
    seed({ ...SEEDED, phase: "creating", created: true });
    localStorage.setItem(
      recordMapStorageKey(persistKey(STORE_KEYS.stagedSandboxSend), SURFACE),
      JSON.stringify({ ...readStagedSandbox(SURFACE), step: "applying" }),
    );
    const unreported = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: null,
    });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [unreported];
    mocks.listSandboxes.mockResolvedValue(listAnswers([unreported]));
    answerHost(SANDBOX_HOST, CODEX_READY);

    await reload();
    expect(readStagedSandbox(SURFACE)?.step).toBe("woken");
    mount();

    const line = await screen.findByTestId("sandbox-setup-line");
    expect(line.textContent).toContain("Waiting for the sandbox…");
    expect(line.textContent).not.toContain("Applying");
    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    expect(screen.queryByTestId("sandbox-setup-step-applying")).toBeNull();
    expect(createChatCalls()).toEqual([]);
  });

  it.each(["unanswered", "timed-out", "keep-waiting"] as const)(
    "resumes a saved %s create with its original key and delivers exactly once",
    async (saved) => {
      seed({ ...SEEDED, phase: "creating", created: false });
      const stage = readStagedSandbox(SURFACE);
      const clientRequestId = stage?.clientRequestId;
      if (clientRequestId === null || clientRequestId === undefined) {
        throw new Error("expected the create's key");
      }
      const name = persistKey(STORE_KEYS.stagedSandboxSend);
      if (saved !== "unanswered") {
        localStorage.setItem(
          recordMapStorageKey(name, SURFACE),
          JSON.stringify({
            ...stage,
            failure: { kind: "timed-out", step: "creating" },
          }),
        );
      }
      if (saved === "keep-waiting") {
        localStorage.setItem(
          recordMapStorageKey(name, `retry-request:${SURFACE}`),
          JSON.stringify({
            id: "earlier-wait",
            clientRequestId,
            action: "keep-waiting",
            userId:
              usePendingSandboxSendStore.getState().sends[SEND_ID]?.userId,
          }),
        );
      }
      mocks.createSandbox.mockResolvedValue({
        kind: "ok",
        accepted: {
          sandboxId: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          sandbox: sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "creating",
          }),
        },
      });
      mocks.listSandboxes.mockResolvedValue(
        listAnswers([
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            guestConfigured: true,
          }),
        ]),
      );
      answerHost(SANDBOX_HOST, CODEX_READY);

      await reload();
      mount();

      await waitForCreateChats(1);
      await waitFor(() => expect(readStagedSandbox(SURFACE)).toBeNull());
      expect(createChatCalls()).toHaveLength(1);
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
      expect(mocks.createSandbox.mock.calls[0][0].clientRequestId).toBe(
        clientRequestId,
      );
    },
  );

  it("retries an uncertain chat create from its saved request after the stage is missing", async () => {
    seed(SEEDED);
    mocks.createChatError = new Error("The reply was lost.");
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Couldn't confirm the agent was created.");
    });
    const firstCalls = createChatCalls();
    if (!Object.hasOwn(firstCalls, 0)) {
      throw new Error("expected a chat create");
    }
    const firstInput = firstCalls[0].input;

    mocks.createChatError = null;
    useStagedSandboxStore.getState().clear(SURFACE);
    await reload();

    const sends = usePendingSandboxSendStore.getState().sends;
    if (!Object.hasOwn(sends, SEND_ID)) {
      throw new Error("expected the pending send after reload");
    }
    const send = sends[SEND_ID];
    usePendingSandboxSendStore.setState({
      sends: {
        ...sends,
        [SEND_ID]: {
          ...send,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "changed content after Send" }],
              },
            ],
          },
          settings: { ...send.settings, model: "changed-model-default" },
        },
      },
    });
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-current" },
    });
    mount();

    const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
    expect(dispatch.textContent).toContain(
      "Couldn't confirm the agent was created.",
    );
    expect(createChatCalls()).toHaveLength(1);
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );
    fireEvent.click(screen.getByTestId("pending-sandbox-dispatch-retry"));

    await waitForCreateChats(2);
    expect(createChatCalls()[1]?.clientHostId).toBe(
      createChatCalls()[0]?.clientHostId,
    );
    expect(createChatCalls()[1]?.input).toEqual(firstInput);
  });

  it("resumes a persisted sending claim without Web Locks or its stage", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Reflect.deleteProperty(navigator, "locks");
    try {
      const input: PendingSandboxSendDispatch["input"] = {
        epicId: "epic-1",
        hostId: SANDBOX_HOST,
        parentId: null,
        title: "",
        chatId: "saved-chat-id",
        workspaceMode: "folderless",
        worktreeIntent: null,
        settings: PICKED_SETTINGS,
        initialMessage: {
          messageId: "saved-message-id",
          clientActionId: "saved-action-id",
          content: MESSAGE_CONTENT,
          sender: { type: "user", userId: "user-1" },
          settings: PICKED_SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
        },
      };
      const dispatch = {
        input,
        delivery: {
          chatId: input.chatId,
          hostId: SANDBOX_HOST,
          sandboxId: SANDBOX_ID,
          readySeconds: 24,
        },
        status: "sending" as const,
      };
      usePendingSandboxSendStore
        .getState()
        .add(pendingSend({ id: SEND_ID, dispatch }));
      await reloadPendingSandboxStores();

      const create = deferred<CreateChatResponseV12>();
      mocks.createChatDeferred = create.promise;
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      try {
        await waitForCreateChats(1);
        expect(createChatCalls()[0]?.input).toEqual(input);
        expect(readStagedSandbox(SURFACE)).toBeNull();

        await act(async () => {
          create.resolve({ chatId: input.chatId });
          await create.promise;
        });
      } finally {
        await resolvePendingCreate(create);
      }
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
        ).toEqual(dispatch.delivery);
      });
      expect(createChatCalls()).toHaveLength(1);
      expect(readStagedSandbox(SURFACE)).toBeNull();
    } finally {
      if (originalLocks === undefined) {
        Reflect.deleteProperty(navigator, "locks");
      } else {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });

  it("does not deliver a delivered send again", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await waitForCreateChats(1);

    await reload();
    mount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(createChatCalls()).toHaveLength(1);
    expect(screen.queryByTestId("pending-sandbox-message")).toBeNull();
    // The record is kept for its ready line.
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
    ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
  });

  it("persists the message and its run settings and no credential or token", () => {
    seed(SEEDED);

    const record = localStorage.getItem(
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), SEND_ID),
    );
    const stage = localStorage.getItem(
      recordMapStorageKey(persistKey(STORE_KEYS.stagedSandboxSend), SURFACE),
    );

    if (record === null || stage === null) throw new Error("nothing persisted");
    for (const json of [record, stage]) {
      expect(
        JSON.stringify(Object.keys(flattenKeys(JSON.parse(json)))),
      ).not.toMatch(
        /token|credential|secret|password|apikey|authorization|cookie/i,
      );
    }
    expect(Object.keys(sendOf(record))).toEqual([
      "id",
      "userId",
      "epicId",
      "request",
      "content",
      "text",
      "settings",
      "createdAt",
      "epicConfirmed",
      "delivery",
    ]);
  });

  it("keeps independent pending records when stale windows each persist one", () => {
    const name = persistKey(STORE_KEYS.pendingSandboxSend);
    const first = createRecordMapStorage("sends");
    const second = createRecordMapStorage("sends");
    first.getItem(name);
    second.getItem(name);
    const p = pendingSend({ id: "send-p" });
    const q = pendingSend({ id: "send-q" });

    first.setItem(
      name,
      JSON.stringify({ state: { sends: { [p.id]: p } }, version: 1 }),
    );
    second.setItem(
      name,
      JSON.stringify({ state: { sends: { [q.id]: q } }, version: 1 }),
    );
    const newStorage = createRecordMapStorage("sends");

    expect(localStorage.getItem(recordMapStorageKey(name, p.id))).toBe(
      JSON.stringify(p),
    );
    expect(localStorage.getItem(recordMapStorageKey(name, q.id))).toBe(
      JSON.stringify(q),
    );
    expect(JSON.parse(newStorage.getItem(name) ?? "{}")).toMatchObject({
      state: { sends: { [p.id]: p, [q.id]: q } },
    });
  });

  it("keeps a pending stage when a stale composer window persists its own pick", () => {
    const name = persistKey(STORE_KEYS.stagedSandboxSend);
    const first = createRecordMapStorage("bySurface");
    const second = createRecordMapStorage("bySurface");
    first.getItem(name);
    second.getItem(name);
    const pendingKey = pendingSendSurfaceKey("send-p");
    const composerKey = "landing:window-2";
    const pending = { phase: "creating", clientRequestId: "send-p" };
    const composer = { phase: "staged" };

    first.setItem(
      name,
      JSON.stringify({
        state: { bySurface: { [pendingKey]: pending } },
        version: 1,
      }),
    );
    second.setItem(
      name,
      JSON.stringify({
        state: { bySurface: { [composerKey]: composer } },
        version: 1,
      }),
    );
    const newStorage = createRecordMapStorage("bySurface");

    expect(localStorage.getItem(recordMapStorageKey(name, pendingKey))).toBe(
      JSON.stringify(pending),
    );
    expect(localStorage.getItem(recordMapStorageKey(name, composerKey))).toBe(
      JSON.stringify(composer),
    );
    expect(JSON.parse(newStorage.getItem(name) ?? "{}")).toMatchObject({
      state: { bySurface: { [pendingKey]: pending, [composerKey]: composer } },
    });
  });
});

async function reloadAdoption(
  target: StagedSandboxTarget,
  send: PendingSandboxSend,
): Promise<void> {
  const source = newConversationSurfaceKey(send.epicId);
  const store = useStagedSandboxStore.getState();
  store.stage(source, target);
  const stage = readStagedSandbox(source);
  if (stage === null) throw new Error("missing initial sandbox pick");
  const transfer = handOverStagedSandbox({
    fromSurfaceKey: source,
    toSurfaceKey: pendingSendSurfaceKey(send.id),
    userId: send.userId,
    stage,
    current: () => readStagedSandbox(source) === stage,
    patch: {
      clientRequestId: null,
      ownerId: null,
      sendTaken: false,
      openTerminal: false,
    },
    restoreCurrent: null,
  });
  if (transfer === null || transfer.uncertain)
    throw new Error("sandbox pick was not handed off");
  usePendingSandboxSendStore.getState().add(send);
  transfer.complete();
  await reloadPendingSandboxStores();
}

describe("a pending send restored with only its initial sandbox pick", () => {
  it("returns the message without its New pick only after the draft is saved", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    await reloadAdoption(
      NEW_TARGET,
      pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
    );
    const write = localStorage.setItem.bind(localStorage);
    let refused = false;
    const drop = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === NEW_CONVERSATION_DRAFTS_KEY) refused = true;
        else write(key, value);
      });
    try {
      mount();
      await waitFor(() => expect(refused).toBe(true));
    } finally {
      drop.mockRestore();
    }

    await reloadPendingSandboxStores();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "staged",
      clientRequestId: null,
    });
    mount();
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    const draft =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    expect(draft).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
    });
    expect(draft?.returnedSandbox).toBeUndefined();
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  it.each(["task", "landing"] as const)(
    "finds the saved %s draft after a lost queue deletion and a stale lock grant",
    async (destination) => {
      onTestFinished(installImmediateExclusiveLocks());
      await reloadAdoption(
        NEW_TARGET,
        pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
      );
      const modal = useNewConversationModalStore;
      const landing = useLandingDraftStore;
      if (destination === "landing")
        modal.getState().setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        SEND_ID,
      );
      const write = localStorage.setItem.bind(localStorage);
      let refused = false;
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name === key && value === "null") refused = true;
          else write(name, value);
        });
      try {
        mount();
        await waitFor(() => expect(refused).toBe(true));
      } finally {
        spy.mockRestore();
      }
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
      await reloadPendingSandboxStores();
      // The waiting tab was open before the previous owner saved the draft.
      const landingKey = persistKey(STORE_KEYS.landingDraft);
      const taskRow = localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY);
      const landingRow = localStorage.getItem(landingKey);
      if (taskRow === null || landingRow === null)
        throw new Error("Missing draft stores");
      if (destination === "task") {
        modal.getState().setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
      } else {
        modal.setState({ draftPatchesByEpicId: {} });
        landing.setState({ drafts: [] });
      }
      write(NEW_CONVERSATION_DRAFTS_KEY, taskRow);
      write(landingKey, landingRow);
      mount();
      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY)).toBe(taskRow);
      expect(localStorage.getItem(landingKey)).toBe(landingRow);
      await modal.persist.rehydrate();
      await landing.persist.rehydrate();
      const task = modal.getState().draftPatchesByEpicId["epic-1"];
      if (destination === "task") {
        expect(task?.content).toEqual(MESSAGE_CONTENT);
        expect(landing.getState().drafts).toEqual([]);
      } else {
        expect(task?.content).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
        expect(landing.getState().drafts).toMatchObject([
          { content: MESSAGE_CONTENT },
        ]);
      }
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    },
  );

  it("keeps a possible Create queued without an exclusive lock, even on a fresh run", async () => {
    await reloadAdoption(
      NEW_TARGET,
      pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
    );
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(ownership.release);
    await ownership.ready;
    const run = harness(
      { createSandbox: () => Promise.resolve(CREDITS_REFUSED) },
      true,
      Date.now(),
    );
    onTestFinished(() => run.directory.dispose());
    mount();
    await runStagedSandbox(
      SURFACE,
      true,
      { taskId: "epic-1", resume: false },
      run.deps,
    );
    expect(run.auth.requests).toEqual([]);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
    ).toEqual(MESSAGE_CONTENT);
  });

  it.each(["newer task draft", "deleted sibling", "removed store"] as const)(
    "respects another tab's %s before the lock arrived",
    async (change) => {
      onTestFinished(installImmediateExclusiveLocks());
      const send = pendingSend({
        id: SEND_ID,
        observationRequestedAt: Date.now(),
      });
      await reloadAdoption(NEW_TARGET, send);
      const modal = useNewConversationModalStore;
      if (change === "newer task draft") {
        modal.getState().setContent(send.epicId, OCCUPIED_NEW_CHAT_CONTENT);
        const newer = localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY);
        if (!newer) throw new Error("Missing saved task draft");
        modal.setState({ draftPatchesByEpicId: {} });
        localStorage.setItem(NEW_CONVERSATION_DRAFTS_KEY, newer);
      } else {
        const before = localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY);
        modal.getState().setContent("sibling", OCCUPIED_NEW_CHAT_CONTENT);
        if (change === "removed store")
          localStorage.removeItem(NEW_CONVERSATION_DRAFTS_KEY);
        else {
          if (!before) throw new Error("Missing empty draft store");
          localStorage.setItem(NEW_CONVERSATION_DRAFTS_KEY, before);
        }
      }
      const durable = localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY);
      mount();
      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY)).toBe(durable);
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { content: MESSAGE_CONTENT, closed: true, returnedSandbox: null },
      ]);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    },
  );

  it.each(["task", "landing"] as const)(
    "keeps the send if the saved %s record has its ID but no document",
    async (destination) => {
      onTestFinished(installImmediateExclusiveLocks());
      const send = pendingSend({
        id: SEND_ID,
        observationRequestedAt: Date.now(),
      });
      await reloadAdoption(NEW_TARGET, send);
      const ownership = holdPendingSandboxSendOwnership(SEND_ID);
      onTestFinished(ownership.release);
      await ownership.ready;
      const draftId = pendingSandboxRecoveryDraftId(SEND_ID);
      if (destination === "task")
        localStorage.setItem(
          NEW_CONVERSATION_DRAFTS_KEY,
          JSON.stringify({
            state: {
              draftPatchesByEpicId: {
                [send.epicId]: { draftId, content: { type: "paragraph" } },
              },
            },
          }),
        );
      else
        localStorage.setItem(
          persistKey(STORE_KEYS.landingDraft),
          JSON.stringify({
            state: { drafts: [{ id: draftId, content: {} }] },
          }),
        );
      returnPendingSandboxSend(SEND_ID);
      await reloadPendingSandboxStores();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
      ).toEqual(MESSAGE_CONTENT);
    },
  );

  it("leaves a newer keyed record alone before its storage event arrives", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    await reloadAdoption(
      NEW_TARGET,
      pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
    );
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(ownership.release);
    await ownership.ready;
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      SURFACE,
    );
    const keyed = JSON.stringify({
      ...readStagedSandbox(SURFACE),
      clientRequestId: "original-key",
      sendTaken: true,
    });
    localStorage.setItem(key, keyed);
    mount();
    expect(localStorage.getItem(key)).toBe(keyed);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
    ).toEqual(MESSAGE_CONTENT);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  it("replays the stored create key when an observed pick has one", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    await reloadAdoption(
      NEW_TARGET,
      pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
    );
    useStagedSandboxStore.getState().report(SURFACE, {
      clientRequestId: "original-key",
      sendTaken: true,
    });
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    mount();
    await screen.findByTestId("sandbox-refusal-line");
    expect(
      mocks.createSandbox.mock.calls.map(
        ([request]) => request.clientRequestId,
      ),
    ).toEqual(["original-key"]);
  });

  it("starts the first create when no request left before reload", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    await reloadAdoption(NEW_TARGET, pendingSend({ id: SEND_ID }));
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    mount();
    await screen.findByTestId("sandbox-refusal-line");
    expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
  });

  it("can still wake an observed existing sandbox", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    await reloadAdoption(
      RESUME_TARGET,
      pendingSend({ id: SEND_ID, observationRequestedAt: Date.now() }),
    );
    mount();
    await waitFor(() => expect(mocks.wake).toHaveBeenCalledTimes(1));
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });
});

describe("a pending send reloaded before its create began", () => {
  it("parks an interrupted create if only the observation write fails", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      phase: "creating",
      created: false,
      send: { epicConfirmed: true },
    });
    await reloadPendingSandboxStores();
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      SEND_ID,
    );
    const write = localStorage.setItem.bind(localStorage);
    let refused = 0;
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((item, value) => {
        if (item === key && value.includes('"observationRequestedAt"')) {
          refused += 1;
          return;
        }
        write(item, value);
      });
    const run = harness({}, true, Date.now());
    try {
      mount();
      await waitFor(() => {
        expect(refused).toBeGreaterThan(0);
        expect(stagedRunActive(SURFACE)).toBe(false);
      });
      const first = refused;
      await runStagedSandbox(
        SURFACE,
        false,
        { taskId: "epic-1", resume: true },
        run.deps,
      );
      expect(refused).toBe(first);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(run.auth.requests).toEqual([]);
    } finally {
      spy.mockRestore();
      run.directory.dispose();
    }
  });

  it("holds the terminal and its create key when the legacy stage cannot yet be hydrated", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      phase: "creating",
      created: false,
      send: { request: { kind: "terminal" }, epicConfirmed: true },
    });
    const saved = readStagedSandbox(SURFACE);
    const name = persistKey(STORE_KEYS.stagedSandboxSend);
    const key = recordMapStorageKey(name, SURFACE);
    useStagedSandboxStore.setState({ bySurface: {} });
    localStorage.removeItem(key);
    localStorage.setItem(
      name,
      JSON.stringify({
        state: { bySurface: { [SURFACE]: saved } },
        version: useStagedSandboxStore.persist.getOptions().version,
      }),
    );
    const write = localStorage.setItem.bind(localStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((item, value) => {
        if (item === key) throw new DOMException("full", "QuotaExceededError");
        write(item, value);
      });
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    try {
      await useStagedSandboxStore.persist.rehydrate();
      await ownership.ready;
      mount();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.request.kind,
      ).toBe("terminal");
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      ownership.release();
      cleanup();
      await useStagedSandboxStore.persist.rehydrate();
    }
    expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe(
      saved?.clientRequestId,
    );
  });

  it.each([true, null])(
    "hands an existing sandbox its message when the older host lacks environment.status, guest setup %s",
    async (guestConfigured) => {
      seed({ ...SEEDED, target: RESUME_TARGET });
      mocks.settingsUnsupported = true;
      answerHost(SANDBOX_HOST, CODEX_READY);
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            guestConfigured,
          }),
        ],
        Date.now() + 60_000,
      );
      mount();
      await waitForCreateChats(1);
      expect(createChatCalls()).toHaveLength(1);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    },
  );

  it("delivers once after a restart when a delayed handoff finds the guest configured, the binding and the settings ready", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: true,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    const unconfigured = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: false,
    });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [unconfigured];
    mocks.listSandboxes.mockResolvedValue(listAnswers([unconfigured]));
    mount();
    await screen.findByTestId("sandbox-setup-line");
    expect(createChatCalls()).toEqual([]);

    // A closed window: the stage and the send are read back from storage.
    cleanup();
    await reloadPendingSandboxStores();
    const configured = { ...unconfigured, guestConfigured: true };
    mocks.sandboxes = [configured];
    mocks.listSandboxes.mockResolvedValue(listAnswers([configured]));
    mount();

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)).toBeNull();
    });
    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("stops writing the seen marker after its first refusal, though fresh identical lists keep listing the row", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: true,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    const listed = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "creating",
    });
    const real = localStorage.setItem.bind(localStorage);
    let refused = 0;
    const denied = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((name, value) => {
        if (name.includes(SEND_ID) && value.includes('"rowSeen":true')) {
          refused += 1;
          throw new DOMException("full", "QuotaExceededError");
        }
        real(name, value);
      });
    try {
      mount();
      const readAt = Date.now() + 60_000;
      answerSandboxRows([listed], readAt);
      await waitFor(() => {
        expect(refused).toBeGreaterThan(0);
      });
      const afterFirst = refused;

      for (let answer = 1; answer <= 3; answer += 1) {
        answerSandboxRows([{ ...listed }], readAt + answer * 1_000);
        await act(async () => {});
      }

      expect(refused).toBe(afterFirst);
    } finally {
      denied.mockRestore();
    }
  });

  it("is not started, noticed or retried by its automatic drivers when storage refuses the larger creating stage", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      usePendingSandboxSendStore
        .getState()
        .add(pendingSend({ id: SEND_ID, epicConfirmed: true }));
      const key = pendingSendSurfaceKey(SEND_ID);
      useStagedSandboxStore.getState().stage(key, NEW_TARGET);
      useStagedSandboxStore
        .getState()
        .report(key, { sendTaken: true, clientRequestId: SEND_ID });
      await reloadPendingSandboxStores();
      const runHarness = harness({}, true, Date.now());
      const real = localStorage.setItem.bind(localStorage);
      let refused = 0;
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (!value.includes('"phase":"creating"')) {
            real(name, value);
            return;
          }
          refused += 1;
          throw new DOMException("full", "QuotaExceededError");
        });
      const noticesBefore = toast
        .getHistory()
        .filter(
          (entry) =>
            "title" in entry && entry.title === "Couldn't save your draft.",
        ).length;
      try {
        mount();
        await waitFor(() => expect(refused).toBe(1));
        await runStagedSandbox(
          key,
          false,
          { taskId: "epic-1", resume: false },
          runHarness.deps,
        );

        expect(mocks.createSandbox).not.toHaveBeenCalled();
        expect(refused).toBe(1);
        expect(readStagedSandbox(key)).toMatchObject({
          phase: "staged",
          failure: null,
        });
        expect(
          toast
            .getHistory()
            .filter(
              (entry) =>
                "title" in entry && entry.title === "Couldn't save your draft.",
            ).length - noticesBefore,
        ).toBe(0);

        await runStagedSandbox(
          key,
          false,
          { taskId: "epic-1", resume: false, press: true },
          runHarness.deps,
        );

        expect(refused).toBe(2);
        expect(runHarness.auth.requests).toEqual([]);
        expect(
          toast
            .getHistory()
            .filter(
              (entry) =>
                "title" in entry && entry.title === "Couldn't save your draft.",
            ).length - noticesBefore,
        ).toBe(1);
      } finally {
        spy.mockRestore();
      }
    } finally {
      restoreLocks();
    }
  });
});

describe("a send opened in two windows", () => {
  it("rehydrates after a foreign owner releases and does not deliver its stale pending record", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    const foreignHold = Promise.withResolvers<void>();
    const locks = {
      request: vi.fn(
        (_name: string, _options: LockOptions, callback: () => Promise<void>) =>
          foreignHold.promise.then(callback),
      ),
    };
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: locks,
    });
    try {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(locks.request).toHaveBeenCalledTimes(1);
      });
      expect(createChatCalls()).toEqual([]);

      // The other window finished while this one waited. Its storage event has
      // not reached this stale window; the grant-time rehydrate is the guard.
      localStorage.setItem(
        recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), SEND_ID),
        "null",
      );
      localStorage.setItem(
        recordMapStorageKey(persistKey(STORE_KEYS.stagedSandboxSend), SURFACE),
        "null",
      );
      foreignHold.resolve();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(createChatCalls()).toEqual([]);
      expect(readStagedSandbox(SURFACE)).toBeNull();
    } finally {
      if (originalLocks === undefined) {
        Reflect.deleteProperty(navigator, "locks");
      } else {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });

  it("cancels a queued lock when its driver unmounts", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    const locks = {
      request: vi.fn(
        (
          _name: string,
          _options: LockOptions,
          _callback: () => Promise<void>,
        ) => new Promise<void>(() => undefined),
      ),
    };
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: locks,
    });
    try {
      seed(SEEDED);
      const view = mount();

      await waitFor(() => {
        expect(locks.request).toHaveBeenCalledTimes(1);
      });
      view.unmount();
      await act(async () => {
        await Promise.resolve();
      });

      expect(locks.request.mock.calls.at(0)?.[1].signal?.aborted).toBe(true);
      expect(createChatCalls()).toEqual([]);
    } finally {
      if (originalLocks === undefined) {
        Reflect.deleteProperty(navigator, "locks");
      } else {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });
});

describe("a send whose sandbox cannot take it", () => {
  it("keeps a sandbox lifecycle failure when the requested agent is ready", () => {
    seed(SEEDED);
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: {
        kind: "failed",
        code: "PROVIDER_CREATE_FAILED",
        step: "delivering",
      },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    expect(readStagedSandbox(SURFACE)?.failure).toEqual({
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "delivering",
    });
    expect(createChatCalls()).toEqual([]);
  });

  it("ends the send when the sandbox failed while it was created, gives the message back to a closed Draft, and never delivers", async () => {
    seed({ ...SEEDED, phase: "creating", created: true });
    const failed = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "failed",
      failureCode: "PROVIDER_CREATE_FAILED",
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([failed]));
    // The account's list is one fact: the control plane and the strip read it.
    answerSandboxRows([failed], Date.now() + 60_000);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expectSendRecovered("chat");
  });

  it("settles to the refusal in place when the create is refused, and Choose another host gives the whole message back to the composer, for the pane it named", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({
        ...SEEDED,
        send: { request: { kind: "chat", parentId: null, placement: PANE } },
        phase: "creating",
        created: false,
      });
      mocks.createSandbox.mockResolvedValue({
        kind: "refused",
        status: 402,
        code: "insufficient_credit",
        reason: null,
        shortfallMc: 120,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: "refused",
      });
      mount();

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
          kind: "credits",
        });
      });
      expect(createChatCalls()).toEqual([]);

      fireEvent.click(
        within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
          name: "Use Task host",
        }),
      );

      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        { epicId: "epic-1", tabId: "tab-1", placement: PANE },
      );
    } finally {
      restoreLocks();
    }
  });

  it.each(["chat", "fork"] as const)(
    "re-reads a sandbox gone while the %s record waited, ends the send and sends nothing into it",
    async (kind) => {
      seed({
        ...SEEDED,
        send: {
          ...(kind === "fork" ? { request: FORK_REQUEST } : {}),
          // A row the list once showed: its absence now is real.
          createdSandbox: { sandboxId: SANDBOX_ID, rowSeen: true },
        },
        phase: "creating",
        created: true,
      });
      // The list no longer holds the sandbox: it was destroyed in the gap.
      mocks.listSandboxes.mockResolvedValue(listAnswers([]));
      answerSandboxRows([], Date.now() + 60_000);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expectSendRecovered(kind);
    },
  );
});

describe("a send at its handoff whose sandbox is gone", () => {
  const FRESH = Date.now() + 60_000;

  it.each(
    (["chat", "fork"] as const).flatMap((kind) =>
      (["gone", "failed", "destroying", "destroyed"] as const).map(
        (state) => [kind, state] as const,
      ),
    ),
  )(
    "ends a %s send at its handoff, with no lock to take, when a fresh read shows the sandbox %s",
    async (kind, state) => {
      seed({
        ...SEEDED,
        send: kind === "fork" ? { request: FORK_REQUEST } : {},
        phase: "handoff",
        created: true,
      });
      mocks.listReadAt = FRESH;
      mocks.sandboxes =
        state === "gone"
          ? []
          : [
              sandboxSummaryFixture({
                id: SANDBOX_ID,
                hostId: SANDBOX_HOST,
                state,
              }),
            ];
      // The ended sandbox's host never answers.
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expectSendRecovered(kind);
    },
  );

  it("does not read a list cached before the page mounted as the sandbox being gone", async () => {
    seed({ ...SEEDED, phase: "handoff", created: true });
    mocks.listReadAt = 1;
    mocks.sandboxes = [];
    mount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
  });

  it("leaves a sandbox that is awake in the fresh list alone", async () => {
    seed({ ...SEEDED, phase: "handoff", created: true });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [
      sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
      }),
    ];
    mount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
  });

  it("reads the list again on the poll tick while it waits for the agent", async () => {
    seed({ ...SEEDED, phase: "handoff", created: true });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    // The driver mounts its work once it holds the send: await that grant.
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    try {
      await act(async () => {
        await ownership.ready;
      });
    } finally {
      ownership.release();
    }
    mocks.refetchSandboxes.mockClear();

    act(() => {
      vi.advanceTimersByTime(2_100);
    });

    expect(mocks.refetchSandboxes).toHaveBeenCalled();
  });
});

describe("a send whose task may not exist yet", () => {
  it("gives a record that came back from a reload without its task confirmed back to a start-task draft, creating and waking nothing", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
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
    try {
      // Seeded the way a rehydrated record is: this window never handed it.
      seed({
        ...SEEDED,
        send: { epicConfirmed: false },
        phase: "creating",
        created: false,
      });
      const key = readStagedSandbox(SURFACE)?.clientRequestId;
      mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
      const before = composerStages();
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      // Its only copy is not dropped: the message is a draft again, put away
      // in the Drafts list, with the composer left where it was.
      // It keeps its sandbox, and the create's key: that create may have
      // been accepted, and the draft's Send must name it again.
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          content: MESSAGE_CONTENT,
          settings: PICKED_SETTINGS,
          closed: true,
          returnedSandbox: { target: NEW_TARGET, clientRequestId: key },
        },
      ]);
      expectOnlyTheRecordWritten(before);
      expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    } finally {
      if (originalLocks === undefined) {
        Reflect.deleteProperty(navigator, "locks");
      } else {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });

  it("keeps an unconfirmed send in a shell without exclusive locks", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Reflect.deleteProperty(navigator, "locks");
    try {
      seed({
        ...SEEDED,
        send: { epicConfirmed: false },
        phase: "creating",
        created: false,
      });
      mount();
      await act(async () => {
        await Promise.resolve();
      });

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(readStagedSandbox(SURFACE)).not.toBeNull();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    } finally {
      if (originalLocks !== undefined) {
        Object.defineProperty(navigator, "locks", originalLocks);
      }
    }
  });

  it("gives a confirmed send whose stage is gone back to its task's composer, and leaves another account's send alone", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      usePendingSandboxSendStore
        .getState()
        .add(pendingSend({ id: "foreign-send", userId: "user-other" }));
      mount();
      await act(async () => {
        await Promise.resolve();
      });
      // Another account's: this one's driver never takes it up.
      expect(
        usePendingSandboxSendStore.getState().sends["foreign-send"],
      ).toBeDefined();
      cleanup();

      usePendingSandboxSendStore.setState({ sends: {} });
      usePendingSandboxSendStore.getState().add(pendingSend({ id: SEND_ID }));
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
      expect(createChatCalls()).toEqual([]);
    } finally {
      restoreLocks();
    }
  });

  it("gives a send whose stage is gone back once the stages finish loading after the driver mounted", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    // An earlier build's single map holds another stage; migrating it needs room.
    const name = persistKey(STORE_KEYS.stagedSandboxSend);
    const other = recordMapStorageKey(name, "landing:other-window");
    useStagedSandboxStore.getState().stage("landing:other-window", NEW_TARGET);
    const otherStage: unknown = JSON.parse(
      localStorage.getItem(other) ?? "null",
    );
    useStagedSandboxStore.setState({ bySurface: {} });
    for (const key of Object.keys(localStorage))
      if (key.startsWith(name)) localStorage.removeItem(key);
    localStorage.setItem(
      name,
      JSON.stringify({
        state: {
          bySurface: { "landing:other-window": otherStage },
        },
        version: useStagedSandboxStore.persist.getOptions().version,
      }),
    );
    const write = localStorage.setItem.bind(localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((item, value) => {
        if (item === other)
          throw new DOMException("full", "QuotaExceededError");
        write(item, value);
      });
    try {
      await useStagedSandboxStore.persist.rehydrate();
      expect(useStagedSandboxStore.persist.hasHydrated()).toBe(false);
      // A send no earlier driver held, so its surface's hold is this mount's.
      const id = "send-after-late-load";
      usePendingSandboxSendStore.getState().add(pendingSend({ id }));
      const surfaceKey = pendingSendSurfaceKey(id);
      expect(handoffOwnerLive(surfaceKey, null)).toBe(false);
      mount();
      // The driver mounts once its ownership's own load attempt has failed,
      // and holds the send's surface in the same commit as its recovery.
      await waitFor(() => {
        expect(handoffOwnerLive(surfaceKey, null)).toBe(true);
      });
      // An unfinished load cannot prove the stage lost.
      expect(usePendingSandboxSendStore.getState().sends[id]).toBeDefined();

      full.mockRestore();
      await act(async () => {
        await useStagedSandboxStore.persist.rehydrate();
      });
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT });
    } finally {
      full.mockRestore();
      restoreLocks();
    }
  });

  it("waits through reads that have not listed the accepted create yet, and calls it gone only after a read has seen it", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      const fresh = Date.now() + 60_000;
      // An accepted create still booting (not the handoff, which implies a seen row).
      seed({ ...SEEDED, phase: "creating", created: true });
      answerHost(SANDBOX_HOST, CODEX_READY);
      mocks.listSandboxes.mockResolvedValue(listAnswers([]));
      // Reads so far predate the request, so they prove nothing either way.
      mocks.listReadSentAt = 0;
      answerSandboxRows([], 0);
      mount();
      // The runner records the accepted create under the owner the driver holds.
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore
            .getState()
            .recordCreatedSandbox(SEND_ID, SANDBOX_ID),
        ).toBe(true);
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.createdSandbox,
      ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });

      mocks.listReadSentAt = fresh;
      answerSandboxRows([], fresh);
      // Fresh reads miss the row: it has never been seen, so it is not gone.
      mocks.listReadSentAt = fresh + 1;
      answerSandboxRows([], fresh + 1);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);

      const row = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
      });
      mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
      mocks.listReadSentAt = fresh + 2;
      answerSandboxRows([row], fresh + 2);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.createdSandbox,
        ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
      });

      // Seen once, then missing: now it is gone.
      mocks.listSandboxes.mockResolvedValue(listAnswers([]));
      mocks.listReadSentAt = fresh + 3;
      answerSandboxRows([], fresh + 3);
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(createChatCalls()).toEqual([]);
    } finally {
      cleanup();
      // The run the driver took up must end before the shared surface is reused.
      await waitFor(
        () => {
          expect(stagedRunActive(SURFACE)).toBe(false);
        },
        { timeout: 8000 },
      );
      restoreLocks();
    }
  });

  it("keeps a confirmed record from a reload and takes up its create", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: false,
    });
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    mount();

    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
  });

  it("starts a landing send's create only once its task's create has answered", async () => {
    const composerSurface = "landing:draft-1";
    useStagedSandboxStore.getState().stage(composerSurface, NEW_TARGET);
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    const id = handPendingSandboxSend({
      fromSurfaceKey: composerSurface,
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
      content: MESSAGE_CONTENT,
      text: "fix the login bug",
      settings: PICKED_SETTINGS,
      epicConfirmed: false,
      now: Date.now(),
    });
    expect(id).not.toBeNull();
    mount();
    await act(async () => {
      await Promise.resolve();
    });

    // The task's create is still on its way: nothing is created, the send stays.
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
      id,
    ]);

    act(() => {
      if (id !== null) confirmPendingSandboxSendEpic(id);
    });

    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a send recovered without its message going back to a task", () => {
  const SAVED_LINE = "Your message wasn't sent; it's saved in your drafts.";
  let restoreLocks: () => void = () => undefined;
  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(() => {
    restoreLocks();
  });

  /** The driver, which carries the app's receipts, as a window with no task open has it. */
  function mountDriverWithReceipts(): void {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <RunnerHostContext.Provider value={RUNNER_HOST}>
        <QueryClientProvider client={client}>
          <PendingSandboxSendsDriver />
        </QueryClientProvider>
      </RunnerHostContext.Provider>,
    );
  }

  async function sendRecovered(): Promise<void> {
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
  }

  it("records a receipt for an unconfirmed send recovered into a landing draft", async () => {
    // Seeded the way a rehydrated record is: this window never handed it.
    seed({
      ...SEEDED,
      send: { epicConfirmed: false },
      phase: "creating",
      created: false,
    });
    mountDriverWithReceipts();

    await sendRecovered();
    const [draft] = useLandingDraftStore.getState().drafts;
    expect(draft).toMatchObject({ content: MESSAGE_CONTENT, closed: true });
    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
    ).toMatchObject({
      kind: "recovered",
      epicId: "epic-1",
      userId: "user-1",
      returned: { kind: "landing-draft", draftId: draft.id },
    });
  });

  it("says the message is saved in Drafts after a reload, and Open draft opens that draft", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: false },
      phase: "creating",
      created: false,
    });
    await reloadPendingSandboxStores();
    expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
    mountDriverWithReceipts();

    const toastId = `sandbox-stopped:${SEND_ID}`;
    await waitFor(() => {
      expect(toastSpies.activeReceiptToasts.has(toastId)).toBe(true);
    });
    await sendRecovered();
    const [draft] = useLandingDraftStore.getState().drafts;
    const shown = toastSpies.activeReceiptToasts.get(toastId);
    if (shown === undefined) throw new Error("expected the receipt's toast");
    const view = render(shown.content);
    expect(view.container.textContent).toContain(SAVED_LINE);
    // The receipt did not dismiss itself while the stores settled.
    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
    ).toBeDefined();
    expect(toastSpies.activeReceiptToasts.has(toastId)).toBe(true);

    fireEvent.click(
      within(view.container).getByRole("button", { name: "Open draft" }),
    );

    expect(useLandingDraftStore.getState().activeDraftId).toBe(draft.id);
    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
    ).toBeUndefined();
  });

  it("saves a recovered web canvas capture as one whole draft that a reload or a duplicated tab never doubles or installs into a free composer", async () => {
    installFreshIndexedDb();
    onTestFinished(resetDraftBlobTransportForTests);
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]),
    );
    const capture: CanvasAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: uuidv4(),
      source: {
        kind: "canvas",
        artifactId: uuidv4(),
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: hash,
      droppedElementCount: 0,
    };
    const seedRecovered = () =>
      seed({
        ...SEEDED,
        phase: "creating",
        created: false,
        send: {
          epicConfirmed: false,
          request: {
            kind: "chat",
            parentId: null,
            placement: null,
            browserAnnotations: [capture],
          },
        },
      });
    seedRecovered();
    mountDriverWithReceipts();

    await sendRecovered();
    const toastId = `sandbox-stopped:${SEND_ID}`;
    await waitFor(() => {
      expect(toastSpies.activeReceiptToasts.has(toastId)).toBe(true);
    });
    const shown = toastSpies.activeReceiptToasts.get(toastId);
    if (shown === undefined) throw new Error("expected the receipt's toast");
    const view = render(shown.content);
    expect(view.container.textContent).toContain(SAVED_LINE);
    const [draft] = useLandingDraftStore.getState().drafts;
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(draft.wholeDraftAnnotations).toEqual([capture]);
    expect(draft.content).toEqual(MESSAGE_CONTENT);
    expect(landingLiveImageRootHashes().has(hash)).toBe(true);
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);

    fireEvent.click(
      within(view.container).getByRole("button", { name: "Open draft" }),
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(draft.id);

    await act(async () => {
      await useLandingDraftStore.persist.rehydrate();
    });
    seedRecovered();
    mountDriverWithReceipts();
    await sendRecovered();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0]?.id).toBe(draft.id);
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
  });

  it("navigates the installed phone to the chat and host a canvas message returned to, and a web tab does not navigate", async () => {
    installFreshIndexedDb();
    onTestFinished(resetDraftBlobTransportForTests);
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]),
    );
    const capture: CanvasAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: uuidv4(),
      source: {
        kind: "canvas",
        artifactId: uuidv4(),
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: hash,
      droppedElementCount: 0,
    };
    const chatId = uuidv4();
    const intents: TabActivationIntent[] = [];
    const router: KeybindingRouter = {
      getPathname: () => "/",
      navigateHome: () => undefined,
      navigateSettings: () => undefined,
      navigateToEpic: () => undefined,
      navigateToEpicTab: () => undefined,
      navigateToEpicList: () => undefined,
      navigateSettingsSection: () => undefined,
      navigateToTabIntent: (intent) => {
        intents.push(intent);
      },
      goBack: () => undefined,
      goForward: () => undefined,
      isHistoryNavAvailable: () => false,
      canGoBack: () => false,
      canGoForward: () => false,
    };
    const mountReceipts = (): void => {
      render(
        <CommandPaletteRouterContext.Provider value={router}>
          <StoppedSandboxSendReceipts />
        </CommandPaletteRouterContext.Provider>,
      );
    };
    const returnMessage = async (
      id: string,
      kind: "chat" | "landing-draft",
    ): Promise<void> => {
      usePendingSandboxSendStore.getState().add(
        pendingSend({
          id,
          request: {
            kind: "message",
            chatId,
            hostId: SANDBOX_HOST,
            browserAnnotations: [capture],
          },
        }),
      );
      const owner = holdPendingSandboxSendOwnership(id);
      expect(await owner.ready).toBe(true);
      expect(await returnPendingSandboxMessage(id, false, true)).toMatchObject({
        kind,
      });
      owner.release();
    };

    const webSendId = uuidv4();
    const phoneSendId = uuidv4();
    mountReceipts();
    await returnMessage(webSendId, "landing-draft");
    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[webSendId]
        ?.returnChatHostId,
    ).toBeUndefined();
    expect(intents).toEqual([]);

    cleanup();
    useStoppedSandboxSendReceiptStore.setState({ receipts: {}, strips: {} });
    setMobileApp(true);
    onTestFinished(() => setMobileApp(false));
    mountReceipts();
    await returnMessage(phoneSendId, "chat");

    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[phoneSendId],
    ).toMatchObject({ returnChatHostId: SANDBOX_HOST });
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      kind: "open-epic",
      epicId: "epic-1",
      preparation: {
        kind: "open-tile",
        node: { type: "chat", id: chatId, hostId: SANDBOX_HOST },
      },
    });
  });

  it("keeps the recovered line when the boot restores another draft's sandbox as a composer stage, and Open draft still opens its draft", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: false },
      phase: "creating",
      created: false,
    });
    await reloadPendingSandboxStores();
    mountDriverWithReceipts();
    const toastId = `sandbox-stopped:${SEND_ID}`;
    await waitFor(() => {
      expect(toastSpies.activeReceiptToasts.has(toastId)).toBe(true);
    });
    await sendRecovered();
    const [draft] = useLandingDraftStore.getState().drafts;

    // Another open draft names a sandbox, and the landing composer stages it.
    useLandingDraftStore.getState().installLandingDraft({
      id: "other-draft",
      content: MESSAGE_CONTENT,
      selection: null,
      lastTouchedAt: Date.now(),
      settings: PICKED_SETTINGS,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: { target: NEW_TARGET, clientRequestId: null },
      namedHostId: null,
      durability: "saved",
    });
    const composerSurface = composerSurfaceKey(null);
    renderHook(() =>
      useLandingReturnedSandbox(composerSurface, "other-draft", true),
    );
    await waitFor(() => {
      expect(readStagedSandbox(composerSurface)).toMatchObject({
        target: NEW_TARGET,
      });
    });

    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
    ).toBeDefined();
    expect(toastSpies.activeReceiptToasts.has(toastId)).toBe(true);
    const shown = toastSpies.activeReceiptToasts.get(toastId);
    if (shown === undefined) throw new Error("expected the receipt's toast");
    const view = render(shown.content);
    fireEvent.click(
      within(view.container).getByRole("button", { name: "Open draft" }),
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(draft.id);
  });

  it("dismisses a cancelled receipt when a composer stage appears", async () => {
    const restoreCreate = deferred<SandboxCreateFetchResult>();
    seed({ ...SEEDED, phase: "creating", created: false });
    mocks.createSandbox.mockReturnValue(restoreCreate.promise);
    mount();
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "unconfirmed" },
      });
    });
    const cancel = await screen.findByRole("button", {
      name: "Cancel the message",
    });
    await waitFor(() => expect(cancel).not.toHaveProperty("disabled", true));
    fireEvent.click(cancel);
    // The task is open, so its strip says it.
    await screen.findByTestId("sandbox-stopped-line");
    expect(
      useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
    ).toMatchObject({ kind: "cancelled" });

    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(composerSurfaceKey(null), NEW_TARGET);
    });

    await waitFor(() => {
      expect(
        useStoppedSandboxSendReceiptStore.getState().receipts[SEND_ID],
      ).toBeUndefined();
    });
    expect(screen.queryByTestId("sandbox-stopped-line")).toBeNull();
    await act(async () => {
      restoreCreate.resolve(CREDITS_REFUSED);
      await restoreCreate.promise;
    });
  });

  it("adds no receipt for a confirmed send whose message went to Drafts because the composer was occupied", async () => {
    // Its stage is gone and its task confirmed: the composer holds another
    // message, so this one is saved in Drafts.
    usePendingSandboxSendStore
      .getState()
      .add(pendingSend({ id: SEND_ID, epicConfirmed: true }));
    useNewConversationModalStore
      .getState()
      .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
    mountDriverWithReceipts();

    await sendRecovered();
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: MESSAGE_CONTENT, closed: true },
    ]);
    expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
    expect(toastSpies.activeReceiptToasts.size).toBe(0);
  });

  it("adds no receipt for an ended send saved to Drafts", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: false, ended: true },
      phase: "creating",
      created: false,
    });
    mountDriverWithReceipts();

    await sendRecovered();
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: MESSAGE_CONTENT, closed: true },
    ]);
    expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
    expect(toastSpies.activeReceiptToasts.size).toBe(0);
  });

  it("neither withdraws nor records a receipt for an unconfirmed send this window handed in", async () => {
    const composerSurface = "landing:draft-1";
    useStagedSandboxStore.getState().stage(composerSurface, NEW_TARGET);
    const id = handPendingSandboxSend({
      fromSurfaceKey: composerSurface,
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
      content: MESSAGE_CONTENT,
      text: "fix the login bug",
      settings: PICKED_SETTINGS,
      epicConfirmed: false,
      now: Date.now(),
    });
    if (id === null) throw new Error("expected the Send to hand over");
    mountDriverWithReceipts();
    // The driver has taken the send up once it holds its ownership.
    const ownership = holdPendingSandboxSendOwnership(id);
    try {
      await act(async () => {
        await ownership.ready;
      });
    } finally {
      ownership.release();
    }

    expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
      id,
    ]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
  });
});

describe("a send whose sandbox rests while it waits for the agent", () => {
  const FRESH = Date.now() + 60_000;

  function rowIn(state: "suspended" | "stopped" | "awake"): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      ...(state === "awake" ? { guestConfigured: true } : {}),
    });
  }

  it.each(["suspended", "stopped"] as const)(
    "brings the message back past handoff when a %s sandbox rests, and wakes nothing",
    async (state) => {
      onTestFinished(installImmediateExclusiveLocks());
      seed({ ...SEEDED, phase: "handoff", created: true });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn(state)];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT });
    },
  );

  it("mounted fresh as after a reload, never wakes a sandbox found at rest: the message goes back on it and the footer says so", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: { kind: "chat", parentId: null, placement: null } },
      phase: "creating",
      created: true,
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "creating",
      step: "booting",
      failure: null,
    });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("suspended")];
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("suspended")]));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      content: MESSAGE_CONTENT,
      returnedSandbox: {
        target: {
          kind: "existing",
          hostId: SANDBOX_HOST,
          sandboxId: SANDBOX_ID,
          verb: "resume",
        },
      },
    });
    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain(
      "build-box is suspended · your next message resumes it",
    );
  });

  it("cancels a terminal request from a legacy handoff whose sandbox rests, waking nothing", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      send: { request: { kind: "terminal" }, text: "" },
      target: NEW_TARGET,
      phase: "handoff",
      created: true,
      elapsedSeconds: 24,
    });
    useStagedSandboxStore.getState().report(SURFACE, { openTerminal: false });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("suspended")];
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each(["no row", "a stale awake row"] as const)(
    "waits for a fresh sandbox row before opening after seeing %s",
    async (staleProjection) => {
      seed({
        send: { request: { kind: "terminal" }, text: "" },
        target: NEW_TARGET,
        phase: "handoff",
        created: true,
        elapsedSeconds: 24,
      });
      useStagedSandboxStore.getState().report(SURFACE, { openTerminal: false });
      mocks.listReadAt = 0;
      mocks.sandboxes = staleProjection === "no row" ? [] : [rowIn("awake")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      mount();

      await waitFor(() => {
        const current = readStagedSandbox(SURFACE);
        expect(
          current?.openTerminal === true ||
            mocks.openTile.mock.calls.length > 0,
        ).toBe(true);
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();

      answerSandboxRows([rowIn("awake")], Date.now() + 60_000);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    },
  );

  it("does not wake a sandbox that is awake", async () => {
    seed({ ...SEEDED, phase: "handoff", created: true });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("awake")];
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.wake).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)?.phase).toBe("handoff");
  });

  it("ends the send when its sandbox is reported failed past handoff, delivering nothing", async () => {
    seed({ ...SEEDED, phase: "handoff", created: true });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [
      sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "failed",
        failureCode: "PROVIDER_CREATE_FAILED",
      }),
    ];
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(mocks.wake).not.toHaveBeenCalled();
    expectSendRecovered("chat");
  });
});

describe("a message for an existing chat whose sandbox rests", () => {
  const FRESH = Date.now() + 60_000;
  const MESSAGE_REQUEST = { kind: "message", chatId: "existing-chat" } as const;

  function rowIn(state: "suspended" | "stopped" | "awake"): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      ...(state === "awake" ? { guestConfigured: true } : {}),
    });
  }

  it("sends from the known-resting chat through the pool and wakes its own sandbox host", async () => {
    const target: RestingChatSandbox = {
      kind: "resting",
      sandbox: { ...rowIn("suspended"), guestConfigured: true },
      configuration: { kind: "personal" },
    };
    mocks.sandboxCatalogue = {
      providers: [],
    };
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);

    const message: ChatComposerSubmitInput = {
      content: MESSAGE_CONTENT,
      contentText: "continue the review",
      attachments: [],
      settings: PICKED_SETTINGS,
      deliveryPolicy: "auto",
      restartConfirmed: false,
      restore: { content: MESSAGE_CONTENT, browserAnnotations: [] },
    };
    const { result } = renderHook(() =>
      useBoundSandboxSend({
        epicId: "epic-1",
        chatId: "existing-chat",
        target,
      }),
    );

    expect(result.current(message)).toBe(true);
    const send = Object.values(usePendingSandboxSendStore.getState().sends)[0];
    expect(send).toMatchObject({
      request: {
        kind: "message",
        chatId: "existing-chat",
        hostId: SANDBOX_HOST,
      },
      delivery: null,
    });
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface)[0]?.target,
    ).toMatchObject({ kind: "existing", hostId: SANDBOX_HOST, verb: "resume" });

    mountInChat();
    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
    });
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(createChatCalls()).toEqual([]);
  });

  it.each([
    ["suspended", RESUME_TARGET],
    ["stopped", START_TARGET],
  ] as const)(
    "returns the message to the chat's composer when a %s sandbox rests past handoff: no wake, no dispatch, no new chat",
    async (state, target) => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        seed({
          ...SEEDED,
          target,
          send: { request: MESSAGE_REQUEST },
          phase: "handoff",
          created: true,
        });
        mocks.listReadAt = FRESH;
        mocks.sandboxes = [rowIn(state)];
        answerHost(SANDBOX_HOST, CODEX_READY);
        mountInChat();

        await waitFor(() => {
          expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        });
        expect(
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
        expect(mocks.createSandbox).not.toHaveBeenCalled();
      } finally {
        restoreLocks();
      }
    },
  );

  describe("refused by its woken sandbox", () => {
    const BOUND_REMEDIES = [
      "Choose a model",
      "Open terminal instead",
      "Choose another host",
      "Cancel the message",
      "Details",
    ];

    function seedRefused(answers: HostAnswers): void {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: MESSAGE_REQUEST },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("awake")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, answers);
    }

    async function refusalLine(
      failure: Partial<StagedSandboxFailure>,
    ): Promise<HTMLElement> {
      const line = await screen.findByTestId("sandbox-refusal-line");
      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject(failure);
      });
      return line;
    }

    it.each([
      [
        "the selected agent absent",
        CODEX_MISSING_FROM_HOST,
        { kind: "no-provider" },
      ],
      ["no agent it can run", CODEX_UNAVAILABLE, { kind: "no-provider" }],
      ["a failed install", CODEX_SETUP_FAILED, { kind: "agent-setup-failed" }],
    ] as const)(
      "offers the bound chat's remedies in order, and no shape change, for %s",
      async (_label, answers, failure) => {
        const restoreLocks = installImmediateExclusiveLocks();
        try {
          seedRefused(answers);
          mountInChat();

          const line = await refusalLine(failure);

          await waitFor(() => {
            expect(
              within(line)
                .getAllByRole("button")
                .map((button) => button.textContent)
                .filter((label) => BOUND_REMEDIES.includes(label)),
            ).toEqual(BOUND_REMEDIES);
          });
          expect(
            within(line).queryByRole("button", { name: /Change shape/ }),
          ).toBeNull();
          expect(createChatCalls()).toEqual([]);
        } finally {
          restoreLocks();
        }
      },
    );

    it("Choose another host hands the message back to the chat's composer, then opens the chat's clone flow", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      const openClone = vi.fn<() => void>();
      const unregister = registerChatCloneOpener("existing-chat", openClone);
      try {
        seedRefused(CODEX_MISSING_FROM_HOST);
        mountInChat();
        const line = await refusalLine({ kind: "no-provider" });

        fireEvent.click(
          await within(line).findByRole("button", {
            name: "Choose another host",
          }),
        );

        await waitFor(() => {
          expect(openClone).toHaveBeenCalledOnce();
        });
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(createChatCalls()).toEqual([]);
      } finally {
        unregister();
        restoreLocks();
      }
    });

    it("Choose a model hands the message back to the chat's composer and opens its picker on Traycer", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      const openForHarness = vi.fn<(harnessId: string) => void>();
      const unregister = registerActiveModelPicker({
        toggle: () => undefined,
        openForHarness,
        getSelectionSummary: () => null,
      });
      try {
        seedRefused(CODEX_MISSING_FROM_HOST);
        mountInChat();
        const line = await refusalLine({ kind: "no-provider" });

        fireEvent.click(
          await within(line).findByRole("button", { name: "Choose a model" }),
        );

        expect(openForHarness).toHaveBeenCalledWith("traycer");
        await waitFor(() => {
          expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        });
        expect(
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.content,
        ).toEqual(MESSAGE_CONTENT);
      } finally {
        unregister();
        restoreLocks();
      }
    });
  });

  describe("cancelling while its sandbox rests", () => {
    const OCCUPIED_CHAT_DOC = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "keep my newer draft" }],
        },
      ],
    };

    function seedWaking(): void {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: MESSAGE_REQUEST },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockReturnValue(new Promise(() => undefined));
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("suspended")];
      answerHost(SANDBOX_HOST, CODEX_READY);
      // Cancel is an exit of a failed or unconfirmed wake only: the
      // failure is on the stage before mount, which also auto-expands it.
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "unconfirmed" },
      });
    }

    afterEach(() => {
      handoffHold.held = null;
    });

    it("returns the message to the chat's composer on its own when the sandbox rests, and never sends", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        seedWaking();
        mountInChat();

        await waitFor(() =>
          expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
        );
        expect(
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
      } finally {
        restoreLocks();
      }
    });

    it("shows a busy, disabled Cancel with 'Returning your message…' while the saved-draft import is held, then the saved-drafts receipt with Open draft", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        useComposerDraftStore
          .getState()
          .replaceDraft(epic1Chat("existing-chat"), OCCUPIED_CHAT_DOC, null);
        let releaseHold: () => void = () => undefined;
        handoffHold.held = new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        seedWaking();
        mountInChat();

        fireEvent.click(
          await screen.findByRole("button", { name: "Cancel the message" }),
        );

        const cancel = await screen.findByRole("button", {
          name: "Cancel the message",
        });
        expect(cancel.getAttribute("aria-busy")).toBe("true");
        expect(cancel.hasAttribute("disabled")).toBe(true);
        expect(screen.getByText("Returning your message…")).toBeDefined();
        // Held: the record is still the message's only copy and nothing woke or sent.
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toBeDefined();
        expect(createChatCalls()).toEqual([]);

        releaseHold();

        await waitFor(() =>
          expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
        );
        expect(
          screen.getByText(
            "Your message wasn't sent; it's saved in your drafts.",
          ),
        ).toBeDefined();
        expect(
          screen.getByRole("button", { name: "Open draft" }),
        ).toBeDefined();
        expect(
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.content,
        ).toEqual(OCCUPIED_CHAT_DOC);
      } finally {
        restoreLocks();
      }
    });

    it("keeps the message queued and says so when Cancel's copy in Drafts is dropped beside an occupied composer", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        useComposerDraftStore
          .getState()
          .replaceDraft(epic1Chat("existing-chat"), OCCUPIED_CHAT_DOC, null);
        seedWaking();
        mocks.sandboxes = [rowIn("awake")];
        useStagedSandboxStore.getState().report(SURFACE, {
          failure: { kind: "failed", code: "wake", step: "booting" },
        });
        mountInChat();
        const cancel = await screen.findByRole("button", {
          name: "Cancel the message",
        });
        const write = localStorage.setItem.bind(localStorage);
        const refused = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation((name, value) => {
            // Dropped without an error, as a full browser can.
            if (name !== persistKey(STORE_KEYS.landingDraft))
              write(name, value);
          });
        try {
          fireEvent.click(cancel);
          expect(
            await screen.findAllByText(
              "Couldn't return your message. It is still kept here.",
            ),
          ).toHaveLength(1);
        } finally {
          refused.mockRestore();
        }
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(createChatCalls()).toEqual([]);
      } finally {
        restoreLocks();
      }
    });

    it.each(["all writes", "only the bound composer record"] as const)(
      "keeps the message queued and says so once when Cancel cannot save %s",
      async (scope) => {
        const restoreLocks = installImmediateExclusiveLocks();
        try {
          seedWaking();
          // A wake that failed with the sandbox still not resting.
          mocks.sandboxes = [rowIn("awake")];
          useStagedSandboxStore.getState().report(SURFACE, {
            failure: { kind: "failed", code: "wake", step: "booting" },
          });
          mountInChat();
          const cancel = await screen.findByRole("button", {
            name: "Cancel the message",
          });
          const prior = useComposerDraftStore.getState().drafts;
          const write = localStorage.setItem.bind(localStorage);
          const refused = vi
            .spyOn(Storage.prototype, "setItem")
            .mockImplementation((name, value) => {
              if (scope === "all writes")
                throw new DOMException("full", "QuotaExceededError");
              if (name !== persistKey(STORE_KEYS.composerDraftByTask))
                write(name, value);
            });

          try {
            fireEvent.click(cancel);
            expect(
              await screen.findAllByText(
                "Couldn't return your message. It is still kept here.",
              ),
            ).toHaveLength(1);
          } finally {
            refused.mockRestore();
          }

          expect(useComposerDraftStore.getState().drafts).toEqual(prior);
          await reloadPendingSandboxStores();
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
          ).toEqual(MESSAGE_CONTENT);
          expect(createChatCalls()).toEqual([]);
        } finally {
          restoreLocks();
        }
      },
    );

    it("resumes a return that was requested before a reload: saves the draft, never wakes or sends it", async () => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        seedWaking();
        usePendingSandboxSendStore.setState((state) => ({
          sends: {
            ...state.sends,
            [SEND_ID]: {
              ...state.sends[SEND_ID],
              returnRequested: { saveInDrafts: true },
            },
          },
        }));
        await reloadPendingSandboxStores();
        mountInChat();

        await waitFor(() =>
          expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
        );
        const saved = useLandingDraftStore.getState().drafts;
        expect(saved).toHaveLength(1);
        expect(saved[0]?.closed).toBe(true);
        // The handoff appends its Unsent qualification, so the original text
        // is retained rather than the document being equal to it.
        expect(JSON.stringify(saved[0]?.content)).toContain(
          "fix the login bug",
        );
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
      } finally {
        restoreLocks();
      }
    });

    // The sandbox decision was made when the return began, by Choose another
    // host (none) or Cancel (the sandbox): the driver finishing it after a
    // reload keeps that decision, whatever the stage now says.
    it.each([
      ["no sandbox, as Choose another host decided", null],
      [
        "the sandbox, as Cancel decided",
        { target: RESUME_TARGET, clientRequestId: null },
      ],
    ] as const)(
      "resumes a return requested before a reload with %s on its saved draft",
      async (_label, destination) => {
        const restoreLocks = installImmediateExclusiveLocks();
        try {
          seedWaking();
          useComposerDraftStore
            .getState()
            .replaceDraft(epic1Chat("existing-chat"), OCCUPIED_CHAT_DOC, null);
          usePendingSandboxSendStore.setState((state) => ({
            sends: {
              ...state.sends,
              [SEND_ID]: {
                ...state.sends[SEND_ID],
                returnRequested: { saveInDrafts: false, destination },
              },
            },
          }));
          await reloadPendingSandboxStores();
          mountInChat();

          await waitFor(() =>
            expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
          );
          const saved = useLandingDraftStore.getState().drafts;
          expect(saved).toHaveLength(1);
          expect(saved[0]?.returnedSandbox ?? null).toEqual(
            destination === null ? null : expect.objectContaining(destination),
          );
        } finally {
          restoreLocks();
        }
      },
    );
  });

  describe("once its sandbox is awake", () => {
    let session: MessageSessionHarness;

    beforeEach(() => {
      session = createMessageSessionHarness({
        epicId: "epic-1",
        chatId: "existing-chat",
        hostId: SANDBOX_HOST,
        userId: "user-1",
        settings: PICKED_SETTINGS,
      });
      sessionBridge.handle = session.handle;
    });

    afterEach(() => {
      sessionBridge.handle = null;
    });

    function seedAwakeMessage(): void {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: MESSAGE_REQUEST },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("awake")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, CODEX_READY);
    }

    function sendFrames() {
      return session.sent.filter((frame) => frame.kind === "send");
    }

    /** The one action the session is waiting on. */
    function onlyPendingActionId(): string {
      const ids = Object.keys(session.handle.store.getState().pendingActions);
      expect(ids).toHaveLength(1);
      return ids.join("");
    }

    it("resolves a folded account alias for a bound message before sending it through the chat session", async () => {
      const settings = {
        ...PICKED_SETTINGS,
        profileId: FOLDED_PROFILE_ID,
      };
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: MESSAGE_REQUEST, settings },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("awake")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, foldedProfileAnswers(true));
      session.openAsOwner();
      mountInChat();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.input
          .settings.profileId,
      ).toBe(CANONICAL_CODEX_PROFILE_ID);
      expect(sendFrames()).toMatchObject([
        {
          kind: "send",
          settings: { profileId: CANONICAL_CODEX_PROFILE_ID },
        },
      ]);
      expect(createChatCalls()).toEqual([]);
    });

    it("sends the one message through the chat's own session and keeps the record until the host accepts it", async () => {
      seedAwakeMessage();
      session.openAsOwner();
      mount();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      expect(createChatCalls()).toEqual([]);
      // Sent is not delivered: the record stays, undelivered, until the ack.
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].delivery,
      ).toBeNull();

      session.acknowledgeSend(onlyPendingActionId());

      await waitFor(() => {
        const { sends } = usePendingSandboxSendStore.getState();
        expect(
          Object.hasOwn(sends, SEND_ID) && sends[SEND_ID].delivery === null,
        ).toBe(false);
      });
      expect(sendFrames()).toHaveLength(1);
    });

    it("sends nothing while the dispatch host's context is another account's, and sends once it is the owner's", async () => {
      seedAwakeMessage();
      mocks.requestContextUserId = "user-other";
      session.openAsOwner();
      mount();

      // A refused dispatch does nothing observable after its check, so this
      // bounded wait is the proof that nothing was sent.
      await expect(
        waitFor(() => {
          expect(sendFrames()).toHaveLength(1);
        }),
      ).rejects.toThrow();
      expect(
        Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      ).toBe(true);

      mocks.requestContextUserId = "user-1";
      cleanup();
      mount();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
    });

    it("owns a rejection of its message: one staged Not sent, no automatic second send, and the composer is not restored behind it", async () => {
      seedAwakeMessage();
      session.openAsOwner();
      mountInChat();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      session.rejectSend(onlyPendingActionId(), "the host refused it", null);

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toEqual({
          kind: "not-sent",
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      // The durable pending message owns the rejection: the generic restore
      // must not also put it back in the chat's composer, and nothing resends.
      expect(sendFrames()).toHaveLength(1);
      expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
        SEND_ID,
      ]);
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("existing-chat"))
        ]?.content ?? null,
      ).not.toEqual(MESSAGE_CONTENT);
      expect(createChatCalls()).toEqual([]);
    });

    it.each([
      [CHAT_NOT_CHECKED_CODE, CHAT_POWERS_NOTICE.unchecked, "Report issue"],
      ["CHAT_BEING_UPDATED", CHAT_POWERS_NOTICE.updating, null],
      ["AGENT_CHAT_READ_ONLY", AGENT_CHAT_NOTICE, null],
    ])(
      "says a %s refusal of its message as the chat's tile does, and keeps the message in its Not sent line",
      async (code, notice, report) => {
        const reportable =
          useDesktopDialogStore.getState().reportIssueAvailable;
        useDesktopDialogStore.setState({ reportIssueAvailable: true });
        const warning = vi.spyOn(toast, "warning");
        onTestFinished(() => {
          warning.mockRestore();
          useDesktopDialogStore.setState({ reportIssueAvailable: reportable });
        });
        seedAwakeMessage();
        session.openAsOwner();
        mountInChat();

        await waitFor(() => {
          expect(sendFrames()).toHaveLength(1);
        });
        session.rejectSend(onlyPendingActionId(), "refused", code);

        await waitFor(() => {
          expect(readStagedSandbox(SURFACE)?.failure).toEqual({
            kind: "not-sent",
          });
        });
        expect(warning).toHaveBeenCalledTimes(1);
        const [said, options] = warning.mock.calls[0];
        expect(said).toBe(notice);
        expect(options?.cancel ?? null).toEqual(
          report === null ? null : expect.objectContaining({ label: report }),
        );
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(
          await screen.findByTestId("sandbox-refusal-send-again"),
        ).toBeDefined();
        expect(sendFrames()).toHaveLength(1);
      },
    );

    // The task is open here, so the held message's chat is named by the kind
    // its row gives it: a bot's, a thread's, or a worker's own.
    describe.each([
      ["bot", "bot", {}],
      ["thread", "thread", { chatKind: "thread" }],
      ["worker", "agent", { parentId: "parent-chat" }],
    ] as const)("for a %s the task holds", (noun, kind, overrides) => {
      beforeEach(() => {
        warmEpic("epic-1", [
          chatProjection("existing-chat", overrides),
          chatProjection("parent-chat", {}),
        ]);
      });
      afterEach(coolAllEpics);

      it.each([
        [CHAT_NOT_CHECKED_CODE, "unchecked", "Report issue"],
        ["CHAT_BEING_UPDATED", "updating", null],
      ] as const)(
        "names it in a %s refusal's toast",
        async (code, powers, report) => {
          const reportable =
            useDesktopDialogStore.getState().reportIssueAvailable;
          useDesktopDialogStore.setState({ reportIssueAvailable: true });
          const warning = vi.spyOn(toast, "warning");
          onTestFinished(() => {
            warning.mockRestore();
            useDesktopDialogStore.setState({
              reportIssueAvailable: reportable,
            });
          });
          seedAwakeMessage();
          session.openAsOwner();
          mountInChat();

          await waitFor(() => {
            expect(sendFrames()).toHaveLength(1);
          });
          session.rejectSend(onlyPendingActionId(), "refused", code);

          await waitFor(() => {
            expect(warning).toHaveBeenCalledTimes(1);
          });
          const [said, options] = warning.mock.calls[0];
          expect(said).toBe(chatPowersNotice(powers, kind));
          expect(said).toMatch(new RegExp(`^.* ${noun}\\b`));
          expect(options?.cancel ?? null).toEqual(
            report === null ? null : expect.objectContaining({ label: report }),
          );
        },
      );

      it("names it in the older-computer toast", async () => {
        seedAwakeMessage();
        recordNegotiatedHostManifest(
          SANDBOX_HOST,
          manifestOf(BASE_COMPUTER_METHODS, {
            "epic.createChat": { major: 1, minor: 2 },
          }),
        );
        // The task's lane is on that computer, so the chat reads as older.
        const taskHandle = __getOpenEpicRegistryForTests().peek("epic-1");
        if (taskHandle === null) throw new Error("expected the task's session");
        handleHostIds.set(taskHandle, SANDBOX_HOST);
        session.openAsOwner();
        mountInChat();

        await waitFor(() => {
          expect(toastSpies.show).toHaveBeenCalledWith(
            olderComputerNotice(RESUME_TARGET.name, kind),
          );
        });
        expect(sendFrames()).toEqual([]);
      });
    });

    it("holds a message to a chat on a computer running an older Traycer: Not sent, nothing sent, the message kept, and says why", async () => {
      seedAwakeMessage();
      recordNegotiatedHostManifest(
        SANDBOX_HOST,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 2 },
        }),
      );
      session.openAsOwner();
      mountInChat();

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toEqual({
          kind: "not-sent",
        });
      });
      expect(toastSpies.show).toHaveBeenCalledWith(
        olderComputerNotice(RESUME_TARGET.name, "chat"),
      );
      expect(sendFrames()).toEqual([]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.content,
      ).toEqual(MESSAGE_CONTENT);
      expect(
        await screen.findByTestId("sandbox-refusal-send-again"),
      ).toBeDefined();
    });

    it("keeps its own rejection when an ordinary send already holds the restoration slot: one Not sent, no retry, the first send's restoration untouched, no duplicate recovery copy", async () => {
      seedAwakeMessage();
      session.openAsOwner();
      const ordinary = session.handle.store.getState().sendMessage({
        content: MESSAGE_CONTENT,
        sender: { type: "user", userId: "user-1" },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: MESSAGE_CONTENT, browserAnnotations: [] },
      });
      if (ordinary === null) throw new Error("expected the ordinary send");
      session.rejectSend(
        ordinary.clientActionId,
        "the first was refused",
        null,
      );
      expect(
        session.handle.store.getState().failedSendRestoration?.clientActionId,
      ).toBe(ordinary.clientActionId);

      mountInChat();
      await waitFor(() => {
        expect(sendFrames()).toHaveLength(2);
      });
      const boundActionId = onlyPendingActionId();
      session.rejectSend(boundActionId, "the bound one was refused", null);

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toEqual({
          kind: "not-sent",
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      const state = session.handle.store.getState();
      // The durable record keeps the bound message; nothing retried it.
      expect(sendFrames()).toHaveLength(2);
      expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
        SEND_ID,
      ]);
      // The ordinary send still owns the slot, unconsumed, and the bound
      // rejection left no second recovery copy behind.
      expect(state.failedSendRestoration?.clientActionId).toBe(
        ordinary.clientActionId,
      );
      expect(Object.hasOwn(state.lastCopyPrompts, boundActionId)).toBe(false);
      expect(
        state.errorNotices.some(
          (notice) => notice.clientActionId === boundActionId,
        ),
      ).toBe(false);
      expect(createChatCalls()).toEqual([]);
    });

    it("sends once for a chat bound to OpenCode 1 even though the destination's new-chat Managed 2 setup failed", async () => {
      const traycerSettings = {
        ...PICKED_SETTINGS,
        harnessId: "traycer",
      } as const;
      session = createMessageSessionHarness({
        epicId: "epic-1",
        chatId: "existing-chat",
        hostId: SANDBOX_HOST,
        userId: "user-1",
        settings: traycerSettings,
      });
      sessionBridge.handle = session.handle;
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: MESSAGE_REQUEST, settings: traycerSettings },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("awake")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      // Managed 1 is installed; the line a new chat would start on, Managed 2,
      // failed to set up. The chat itself is recorded on line 1.
      answerHost(SANDBOX_HOST, {
        harnesses: [harnessRow("traycer", {})],
        providers: [
          providerRow("traycer", { status: "installed" }),
          opencodeProviderRow(
            {
              status: "error",
              reason: "disk-full",
              message: "ENOSPC",
              retryAtMs: null,
            },
            {},
          ),
        ],
      });
      session.openAsOwner();
      session.handle.store.setState((state) =>
        state.chat === null
          ? state
          : { chat: { ...state.chat, opencodeLine: 1 } },
      );
      expect(session.handle.store.getState().chat?.opencodeLine).toBe(1);
      mount();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
      expect(createChatCalls()).toEqual([]);
    });

    it("keeps the same message and action ids when the driver mounts again before any acknowledgement", async () => {
      seedAwakeMessage();
      session.openAsOwner();
      const first = mount();

      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      first.unmount();
      mount();
      await act(async () => {
        await Promise.resolve();
      });

      const ids = new Set(sendFrames().map((frame) => frame.messageId));
      expect([...ids]).toHaveLength(1);
      expect(
        Object.keys(session.handle.store.getState().pendingActions),
      ).toHaveLength(1);
      expect(createChatCalls()).toEqual([]);
    });
  });
});

/**
 * Image bytes are read from IndexedDB on the real event loop, which this
 * file's fake clock does not drive, so a wait on a read yields turns until
 * its result lands (`untilClockless`), touching neither clock. It stops when
 * its case ends, so a case that times out never reads a later case's state.
 */
async function untilLanded(landed: () => boolean): Promise<void> {
  const caseState = { ended: false };
  onTestFinished(() => {
    caseState.ended = true;
  });
  await untilClockless(() => caseState.ended || landed());
  if (caseState.ended)
    throw new Error("the case ended before its result landed");
}

describe("a send whose message carries images, delivered on its sandbox", () => {
  const IMAGE_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);

  function withImage(hash: string): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "see this" }],
        },
        {
          type: "imageAttachment",
          attrs: { hash, byHashEligible: true, mimeType: "image/png" },
        },
      ],
    };
  }

  function imageNodes(content: JsonContent): JsonContent[] {
    const found: JsonContent[] = [];
    const visit = (node: JsonContent): void => {
      if (node.type === "imageAttachment") found.push(node);
      for (const child of node.content ?? []) visit(child);
    };
    visit(content);
    return found;
  }

  function sentMessage(): {
    readonly content: JsonContent;
    readonly attachmentsByHash: boolean;
  } {
    const initial = createChatCalls()[0]?.input.initialMessage;
    if (initial === null || initial === undefined) {
      throw new Error("no first message was sent");
    }
    return {
      content: initial.content,
      attachmentsByHash: "attachmentsByHash" in initial,
    };
  }

  beforeEach(() => {
    installFreshIndexedDb();
  });

  afterEach(() => {
    resetDraftBlobTransportForTests();
    resetNegotiatedManifests();
  });

  it("keeps the message's images rooted against the landing GC while it waits, and lets them go once it ends", async () => {
    const hash = "c".repeat(64);
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: { id: "img-1", hash, mimeType: "image/png" },
        },
      ],
    };
    seed({
      ...SEEDED,
      send: { content: imageContent },
      phase: "handoff",
      created: true,
    });

    expect(landingLiveImageRootHashes().has(hash)).toBe(true);

    // Only the window that holds the send can claim and settle it.
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    await ownership.ready;
    try {
      // Only a claimed send can be accepted: the claim keeps the roots too.
      const delivery = {
        chatId: "chat-1",
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      };
      const claimed = usePendingSandboxSendStore
        .getState()
        .beginDispatch(SEND_ID, {
          input: {
            epicId: "epic-1",
            hostId: SANDBOX_HOST,
            parentId: null,
            title: "",
            chatId: "chat-1",
            workspaceMode: "folderless",
            worktreeIntent: null,
            settings: PICKED_SETTINGS,
            initialMessage: {
              messageId: "message-1",
              clientActionId: "action-1",
              content: imageContent,
              sender: { type: "user", userId: "user-1" },
              settings: PICKED_SETTINGS,
              accountContext: { type: "PERSONAL" },
              sentFromHostId: null,
            },
          },
          status: "sending",
          delivery,
        });
      expect(claimed).toBe(true);
      expect(landingLiveImageRootHashes().has(hash)).toBe(true);

      // Delivered: the agent's chat holds the message now, not the send.
      usePendingSandboxSendStore.getState().markDelivered(SEND_ID, delivery);
      expect(landingLiveImageRootHashes().has(hash)).toBe(false);
    } finally {
      ownership.release();
    }
  });

  async function capturedMessage(
    format: "png" | "webp",
  ): Promise<
    CanvasAnnotationRecord & { imageHash: string; imageFileName: string }
  > {
    const bytes =
      format === "png"
        ? IMAGE_BYTES
        : new TextEncoder().encode("RIFF\u0004\u0000\u0000\u0000WEBP");
    const hash = await putAndEnd(landingImageStore.startImageWrite(), bytes);
    return {
      kind: "browser-annotation",
      annotationId: uuidv4(),
      source: {
        kind: "canvas",
        artifactId: uuidv4(),
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: `crop.${format}`,
      imageHash: hash,
      droppedElementCount: 0,
    };
  }

  function captureRequest(capture: BrowserAnnotationRecord) {
    return {
      kind: "chat" as const,
      parentId: null,
      placement: null,
      browserAnnotations: [capture],
    };
  }

  function seedCapture(
    capture: BrowserAnnotationRecord,
    provision: boolean,
  ): void {
    seed({
      ...SEEDED,
      ...(provision ? { phase: "creating" as const, created: false } : {}),
      send: { request: captureRequest(capture) },
    });
  }

  it.each(["empty", "occupied"] as const)(
    "recovers a keyless New send with its attachment and annotation once with an %s task draft",
    async (slot) => {
      onTestFinished(installImmediateExclusiveLocks());
      const capture = await capturedMessage("webp");
      const hash = await putAndEnd(
        landingImageStore.startImageWrite(),
        IMAGE_BYTES,
      );
      const content = withImage(hash);
      const send = pendingSend({
        id: SEND_ID,
        content,
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [capture],
        },
        observationRequestedAt: Date.now(),
      });
      await reloadAdoption(NEW_TARGET, send);
      if (slot === "occupied") {
        useNewConversationModalStore
          .getState()
          .setContent(send.epicId, OCCUPIED_NEW_CHAT_CONTENT);
      }
      mount();
      await untilLanded(
        () =>
          !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      );
      await reloadPendingSandboxStores();
      await useNewConversationModalStore.persist.rehydrate();
      await useLandingDraftStore.persist.rehydrate();
      mount();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      const draft =
        useNewConversationModalStore.getState().draftPatchesByEpicId[
          send.epicId
        ];
      const { drafts } = useLandingDraftStore.getState();
      if (slot === "occupied")
        expect(draft?.content).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
      else expect(draft).toBeUndefined();
      expect(readNewConversationAnnotations(send.epicId)).toEqual([]);
      expect(drafts).toMatchObject([
        {
          closed: true,
          returnedSandbox: null,
          wholeDraftAnnotations: [capture],
        },
      ]);
      expect(
        imageNodes(drafts[0].content).map((node) => node.attrs?.hash),
      ).toEqual([hash]);
      expect(landingDraftImageHashes(drafts[0])).toContain(capture.imageHash);
    },
  );

  it("delivers the first chat message with its capture sidecar and crop to the sandbox", async () => {
    const capture = await capturedMessage("png");
    seedCapture(capture, false);
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => expect(createChatCalls()).toHaveLength(1));
    expect(createChatCalls()[0]?.input).toMatchObject({
      hostId: SANDBOX_HOST,
      initialMessage: { browserAnnotations: [capture] },
    });
    const crops = imageNodes(sentMessage().content);
    expect(crops).toHaveLength(1);
    expect(crops[0]?.attrs?.hash).toBe(capture.imageHash);
    expect(crops[0]?.attrs?.b64content).toEqual(
      Buffer.from(IMAGE_BYTES).toString("base64"),
    );
  });

  it.each(["card only", "repeated editor images"] as const)(
    "returns the editor document after a lost capture reply, reload and rested wake (%s)",
    async (scenario) => {
      onTestFinished(installImmediateExclusiveLocks());
      const capture = await capturedMessage("png");
      const names = scenario === "card only" ? [] : ["first.png", "second.png"];
      const images = names.map((fileName) => ({
        type: "imageAttachment",
        attrs: {
          id: uuidv4(),
          fileName,
          mimeType: "image/png",
          hash: capture.imageHash,
        },
      }));
      seed({
        ...SEEDED,
        send: {
          request: captureRequest(capture),
          content: {
            type: "doc",
            content: [...(MESSAGE_CONTENT.content ?? []), ...images],
          },
        },
      });
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      mocks.createChatError = new Error("The reply was lost.");
      answerHost(SANDBOX_HOST, CODEX_READY);
      const first = mount();
      await untilLanded(
        () =>
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch
            ?.status === "uncertain",
      );
      expect(
        imageNodes(sentMessage().content).map((node) => node.attrs?.b64content),
      ).toEqual(
        Array.from({ length: names.length + 1 }, () =>
          Buffer.from(IMAGE_BYTES).toString("base64"),
        ),
      );
      first.unmount();
      await reloadPendingSandboxStores();
      if (scenario === "card only") {
        // The saved create is now the only source for the missing crop.
        const read = vi.spyOn(landingImageStore, "getImageBytes");
        read.mockResolvedValue(undefined);
        onTestFinished(() => read.mockRestore());
      }
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "suspended",
            environmentId: PERSONAL_ENVIRONMENT_ID,
          }),
        ],
        Date.now() + 120_000,
      );
      mocks.wake.mockResolvedValue({ kind: "rested" });
      mount();
      fireEvent.click(
        await screen.findByTestId("pending-sandbox-dispatch-retry"),
      );
      await untilLanded(
        () =>
          !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      );
      const [draft] = useLandingDraftStore.getState().drafts;
      expect(draft.wholeDraftAnnotations).toEqual([capture]);
      expect(
        imageNodes(draft.content).map((image) => image.attrs?.fileName),
      ).toEqual(names);
      if (scenario === "card only")
        expect(
          foldAnnotationCards(draft.content, [capture]).content?.slice(-2),
        ).toMatchObject([
          {
            type: "paragraph",
            content: [{ text: "Check this element — Board — board.html" }],
          },
          { type: "imageAttachment", attrs: { hash: capture.imageHash } },
        ]);
    },
  );

  it.each(["throws", "drops"] as const)(
    "reports a refused canvas Cancel when storage %s the withdrawal and lets the person try again",
    async (mode) => {
      onTestFinished(installImmediateExclusiveLocks());
      const capture = await capturedMessage("png");
      seedCapture(capture, false);
      answerHost(SANDBOX_HOST, CODEX_UNAVAILABLE);
      mount();
      const cancel = await screen.findByRole("button", {
        name: "Cancel the message",
      });
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        SEND_ID,
      );
      const write = localStorage.setItem.bind(localStorage);
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name !== key || !value.includes('"returnRequested"'))
            write(name, value);
          else if (mode === "throws")
            throw new DOMException("full", "QuotaExceededError");
        });
      try {
        fireEvent.click(cancel);
        expect(
          screen.getByText(
            "Couldn't return your message. It is still kept here.",
          ),
        ).toBeDefined();
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].returnRequested,
        ).toBeUndefined();
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
      } finally {
        refused.mockRestore();
      }
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel the message" }),
      );
      await untilLanded(
        () =>
          !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.map((row) => row.wholeDraftAnnotations),
      ).toEqual([[capture]]);
      expect(createChatCalls()).toEqual([]);
    },
  );

  it("retries a pending capture after its crop read stops responding", async () => {
    const capture = await capturedMessage("png");
    const hash = capture.imageHash;
    landingImageStore.releaseSession(hash);
    const held = Promise.withResolvers<Uint8Array<ArrayBuffer> | undefined>();
    const started = Promise.withResolvers<void>();
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    read.mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      held.resolve(undefined);
      read.mockRestore();
      vi.useRealTimers();
    });
    seedCapture(capture, false);
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    const errorToast = vi.spyOn(toast, "error");
    onTestFinished(() => errorToast.mockRestore());
    mount();
    await started.promise;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    vi.useRealTimers();

    // Not the missing-image line, which asks for the image to be re-added.
    expect(errorToast.mock.calls).toEqual([
      [
        "The capture's image didn't load in time.",
        expect.objectContaining({
          description: "The capture is kept. Retry to send it.",
        }),
      ],
    ]);
    expect(createChatCalls()).toEqual([]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.request,
    ).toMatchObject({ browserAnnotations: [capture] });
    fireEvent.click(screen.getByTestId("sandbox-refusal-send-again"));
    await waitFor(() => expect(createChatCalls()).toHaveLength(1));
    expect(
      imageNodes(sentMessage().content).map((node) => node.attrs?.hash),
    ).toEqual([hash]);
  });

  it("shows the host update on an unclaimed capture after reload and sends after upgrading", async () => {
    const capture = await capturedMessage("png");
    seedCapture(capture, false);
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 4 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("sandbox-refusal-send-again");
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toBeUndefined();
    await reloadPendingSandboxStores();
    mount();
    expect(
      await within(screen.getByTestId("sandbox-refusal-line")).findByText(
        "Update the host to start an agent with this capture.",
      ),
    ).toBeDefined();
    expect(createChatCalls()).toEqual([]);

    act(() => {
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 5 },
      });
    });
    fireEvent.click(screen.getByTestId("sandbox-refusal-send-again"));
    await waitFor(() => expect(createChatCalls()).toHaveLength(1));
    expect(createChatCalls()[0]?.input).toMatchObject({
      initialMessage: { browserAnnotations: [capture] },
    });
  });

  it("returns a failed sandbox create's capture to the original owner's task draft across reload and sign-in", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    onTestFinished(restoreLocks);
    setMobileApp(true);
    onTestFinished(() => setMobileApp(false));
    const capture = await capturedMessage("png");
    seedCapture(capture, true);
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    mount();

    const useTask = await screen.findByRole("button", {
      name: "Use Task host",
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.request,
    ).toMatchObject({
      browserAnnotations: [capture],
    });
    fireEvent.click(useTask);
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID],
    ).toBeUndefined();

    act(() => {
      useAuthStore.getState().setSignedOut();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "other", userName: "Other", email: "other@example.test" },
          { userId: "other", username: "Other" },
          [],
        );
    });
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    const saved = localStorage.getItem(NEW_CONVERSATION_DRAFTS_KEY);
    if (saved === null) throw new Error("No durable new-chat draft");
    await act(async () => {
      useNewConversationModalStore.getState().resetForTests();
      localStorage.setItem(NEW_CONVERSATION_DRAFTS_KEY, saved);
      await useNewConversationModalStore.persist.rehydrate();
    });
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    act(() => userSignedIn());
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    expect(landingLiveImageRootHashes()).toContain(capture.imageHash);
  });

  it.each(["Save in Drafts", "occupied task draft"] as const)(
    "returns the capture and its editable records whole through %s",
    async (destination) => {
      const restoreLocks = installImmediateExclusiveLocks();
      onTestFinished(restoreLocks);
      const canvas = await capturedMessage(
        destination === "Save in Drafts" ? "webp" : "png",
      );
      const browser = {
        tabId: "capture-tab",
        sessionId: "capture-session",
        origin: "https://example.test",
        pageUrl: "https://example.test/details",
        pageTitle: "Details",
      };
      const capture: BrowserAnnotationRecord =
        destination === "Save in Drafts"
          ? {
              ...canvas,
              ...browser,
              source: { kind: "browser", ...browser },
              elements: [],
            }
          : canvas;
      seedCapture(capture, true);
      mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
      if (destination === "occupied task draft") {
        useNewConversationModalStore
          .getState()
          .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
      }
      mount();
      await screen.findByTestId("sandbox-refusal-line");
      act(() => {
        if (destination === "Save in Drafts")
          returnPendingSandboxSendToDraft(SEND_ID);
        else
          fireEvent.click(
            screen.getByRole("button", { name: "Use Start host" }),
          );
      });

      await untilLanded(
        () =>
          !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      );
      const recovered = useLandingDraftStore
        .getState()
        .drafts.find(
          (draft) => draft.id === pendingSandboxRecoveryDraftId(SEND_ID),
        );
      if (recovered === undefined) throw new Error("Missing recovered draft");
      expect(recovered.closed).toBe(true);
      expect(recovered.wholeDraftAnnotations).toEqual([capture]);
      expect(landingDraftImageHashes(recovered)).toEqual([capture.imageHash]);
      expect(landingLiveImageRootHashes()).toContain(capture.imageHash);
      expect(imageNodes(recovered.content)).toEqual([]);
      expect(composerDisplayPlainText(recovered.content)).toBe(
        composerDisplayPlainText(MESSAGE_CONTENT),
      );
      if (destination === "occupied task draft")
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
            ?.content,
        ).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
    },
  );

  it.each(["timed-out", "refused"] as const)(
    "keeps a capture and retries after a %s recovery image read",
    async (failure) => {
      onTestFinished(installImmediateExclusiveLocks());
      const capture = await capturedMessage("png");
      const hash = capture.imageHash;
      seedCapture(capture, true);
      mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
      mount();
      await screen.findByTestId("sandbox-refusal-line");

      const read = vi.spyOn(landingImageStore, "getImageBytes");
      onTestFinished(() => read.mockRestore());
      const held = Promise.withResolvers<Uint8Array<ArrayBuffer> | undefined>();
      if (failure === "timed-out") {
        vi.useFakeTimers();
        onTestFinished(() => {
          vi.useRealTimers();
        });
        read.mockReturnValueOnce(held.promise);
        await act(async () => {
          returnPendingSandboxSendToDraft(SEND_ID);
          await vi.advanceTimersByTimeAsync(
            HANDOFF_IMAGE_RESOLUTION_TIMEOUT_MS,
          );
        });
        vi.useRealTimers();
      } else {
        read.mockRejectedValueOnce(
          new DOMException("Read refused", "NotReadableError"),
        );
        act(() => {
          returnPendingSandboxSendToDraft(SEND_ID);
        });
      }

      const recoveryId = pendingSandboxRecoveryDraftId(SEND_ID);
      const recovered = () =>
        useLandingDraftStore
          .getState()
          .drafts.filter((draft) => draft.id === recoveryId);
      expect(
        await screen.findByText(
          "Couldn't return your message. It is still kept here.",
        ),
      ).toBeDefined();
      expect(read).toHaveBeenCalledWith(hash);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.request,
      ).toMatchObject({ browserAnnotations: [capture] });
      expect(landingLiveImageRootHashes().has(hash)).toBe(true);
      expect(recovered()).toEqual([]);

      fireEvent.click(
        screen.getByRole("button", { name: "Cancel the message" }),
      );
      await untilLanded(
        () =>
          !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
      );
      if (failure === "timed-out") held.resolve(undefined);
      expect(recovered().map((draft) => draft.wholeDraftAnnotations)).toEqual([
        [capture],
      ]);
      expect(landingLiveImageRootHashes().has(hash)).toBe(true);
    },
  );

  it("keeps a saved capture claim when its replay negotiates epic.createChat at 1.4", async () => {
    const capture = await capturedMessage("png");
    seedCapture(capture, false);
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    mocks.createChatError = new Error("The reply was lost.");
    answerHost(SANDBOX_HOST, CODEX_READY);
    const original = mount();
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("uncertain");
    });
    const claim =
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch;
    original.unmount();
    await reloadPendingSandboxStores();

    const messenger = new FloorEnforcingMessenger<HostRpcRegistry>(
      {
        registry: hostRpcRegistry,
        requestId: () => "capture-replay",
        handlers: {
          "epic.createChat": (params) =>
            Promise.resolve({ chatId: params.chatId }),
        },
      },
      new Map([["epic.createChat", { major: 1, minor: 4 }]]),
    );
    const endpoint = { ...mockLocalHostEntry, hostId: SANDBOX_HOST };
    const transportRequest = vi.spyOn(messenger, "request");
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (hostId) => (hostId === SANDBOX_HOST ? endpoint : null),
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        // The send goes out only as the account that queued it.
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
        bearerToken: "synthetic",
      }),
    );
    const targetClient = client.createRequester(endpoint);
    const real = await vi.importActual<typeof epicChatMutations>(
      "@/hooks/epic/use-epic-chat-mutations",
    );
    const useCreate = vi
      .spyOn(epicChatMutations, "useEpicCreateChatForPendingSandbox")
      .mockImplementation((_client, owner) =>
        real.useEpicCreateChatForPendingSandbox(targetClient, owner),
      );
    onTestFinished(() => {
      useCreate.mockRestore();
    });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 4 },
    });
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await waitFor(() => {
      expect(transportRequest).toHaveBeenCalledWith(
        "epic.createChat",
        claim?.input,
        expect.objectContaining({
          requiredHostMethodVersion: {
            method: "epic.createChat",
            version: { major: 1, minor: 5 },
          },
        }),
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.status,
      ).toBe("uncertain");
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryHandledId,
      ).toBeDefined();
    });
    expect(messenger.dispatched).not.toContain("epic.createChat");
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.input,
    ).toEqual(claim?.input);
    expect(
      await screen.findByText(
        "Update the host to start an agent with this capture.",
      ),
    ).toBeDefined();
  });

  it("inlines the bytes from this device when the sandbox does not take images by hash, leaving no hash-only node", async () => {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    seed({
      ...SEEDED,
      send: { content: withImage(hash) },
      phase: "handoff",
      created: true,
    });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 1 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilLanded(() => createChatCalls().length > 0);
    expect(createChatCalls()).toHaveLength(1);
    const { content, attachmentsByHash } = sentMessage();
    const [node] = imageNodes(content);
    expect(imageNodes(content)).toHaveLength(1);
    expect(typeof node.attrs?.b64content).toBe("string");
    expect(attachmentsByHash).toBe(false);
    expect(
      mocks.wire.filter((entry) => entry.startsWith("drafts.putBlob")),
    ).toEqual([]);
  });

  it("uploads the image to the sandbox before the create, and sends by hash, when it takes them", async () => {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    seed({
      ...SEEDED,
      send: { content: withImage(hash) },
      phase: "handoff",
      created: true,
    });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilLanded(() => createChatCalls().length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`, "epic.createChat"]);
    const { content, attachmentsByHash } = sentMessage();
    expect(attachmentsByHash).toBe(true);
    expect(imageNodes(content)[0].attrs?.b64content).toBeUndefined();
    expect(imageNodes(content)[0].attrs?.hash).toBe(hash);
  });

  it("resumes an owner image upload after A to B to A during the held image read", async () => {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<
      Uint8Array<ArrayBuffer> | undefined
    >();
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    read.mockImplementationOnce(() => {
      started.resolve();
      return release.promise;
    });
    onTestFinished(() => {
      release.resolve(undefined);
      read.mockRestore();
    });
    seed({
      ...SEEDED,
      send: { content: withImage(hash) },
      phase: "handoff",
      created: true,
    });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await started.promise;

    mocks.requestContextUserId = "user-b";
    mocks.requestContextUserId = "user-1";
    release.resolve(IMAGE_BYTES);

    await untilLanded(() => createChatCalls().length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`, "epic.createChat"]);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("sends nothing and offers Retry when an image's bytes are nowhere on this device", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      send: { content: withImage("f".repeat(64)) },
      phase: "handoff",
      created: true,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilLanded(
      () => (readStagedSandbox(SURFACE)?.failure ?? null) !== null,
    );
    expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    expect(createChatCalls()).toEqual([]);
    const line = screen.getByTestId("sandbox-refusal-line");
    expect(within(line).getByRole("button", { name: "Retry" })).toBeDefined();
    expect(
      within(line).getByRole("button", { name: "Use Task host" }),
    ).toBeDefined();
  });
});

describe("a new agent's message on its task's own computer, which runs an older Traycer", () => {
  it("is refused for good, not held as uncertain: it says why, and the message waits as Not sent until Cancel gives it back", async () => {
    const error = vi.spyOn(toast, "error");
    onTestFinished(() => error.mockRestore());
    const restoreLocks = installImmediateExclusiveLocks();
    onTestFinished(restoreLocks);
    seed(SEEDED);
    mocks.createChatError = new OlderComputerError(OLDER_TASK_COMPUTER_NOTICE);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const line = await screen.findByTestId("sandbox-refusal-line");
    expect(error).toHaveBeenCalledWith(OLDER_TASK_COMPUTER_NOTICE);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      dispatch: null,
      delivery: null,
    });
    expect(createChatCalls()).toHaveLength(1);

    fireEvent.click(
      within(line).getByRole("button", { name: "Cancel the message" }),
    );

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT });
  });
});

describe("a new agent's message its chat's host refuses because the chat is closed to people", () => {
  it.each([
    [CHAT_NOT_CHECKED_CODE, CHAT_POWERS_NOTICE.unchecked, "Report issue"],
    ["CHAT_BEING_UPDATED", CHAT_POWERS_NOTICE.updating, null],
    ["AGENT_CHAT_READ_ONLY", AGENT_CHAT_NOTICE, null],
  ] as const)(
    "is refused for good on %s, not held as uncertain: it says the chat's sentence, and the message waits as Not sent",
    async (code, notice, report) => {
      const reportable = useDesktopDialogStore.getState().reportIssueAvailable;
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const warning = vi.spyOn(toast, "warning");
      onTestFinished(() => {
        warning.mockRestore();
        useDesktopDialogStore.setState({ reportIssueAvailable: reportable });
      });
      seed(SEEDED);
      mocks.createChatError = new HostRpcError({
        code,
        message: "the host's sentence",
        requestId: "request-1",
        method: "epic.createChat",
        fatalDetails: null,
      });
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await screen.findByTestId("sandbox-refusal-line");
      expect(warning).toHaveBeenCalledTimes(1);
      const [said, options] = warning.mock.calls[0];
      expect(said).toBe(notice);
      expect(options?.cancel ?? null).toEqual(
        report === null ? null : expect.objectContaining({ label: report }),
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toMatchObject({ dispatch: null, delivery: null });
      expect(createChatCalls()).toHaveLength(1);
    },
  );
});

describe("a fork waiting on its sandbox", () => {
  it("does not reopen a model picker when a pending fork's sandbox lacks its agent", async () => {
    seed({ ...SEEDED, send: { request: FORK_REQUEST } });
    answerHost(SANDBOX_HOST, CODEX_MISSING_FROM_HOST);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({
        kind: "no-provider",
      });
    });
    const line = screen.getByTestId("sandbox-refusal-line");
    expect(
      within(line).queryByRole("button", { name: "Choose a model" }),
    ).toBeNull();
    expect(createChatCalls()).toEqual([]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.request,
    ).toEqual(FORK_REQUEST);
  });

  it("withdraws a fork whose sandbox rests past handoff and wakes nothing", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    const request = {
      kind: "fork" as const,
      parentId: null,
      title: "Sandbox fork",
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: "source-chat",
        assistantMessageId: "assistant-message-1",
        interviewBlockId: null,
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      tabId: "tab-1",
    };
    seed({ ...SEEDED, send: { request } });
    mocks.listReadAt = Date.now() + 60_000;
    const resting = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "suspended",
    });
    mocks.sandboxes = [resting];
    mocks.listSandboxes.mockResolvedValue(listAnswers([resting]));
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
  });

  it("retains a fork when its actual sandbox host is v1.0 and dispatches it once only after explicit Retry on v1.1", async () => {
    const request = {
      kind: "fork" as const,
      parentId: null,
      title: "Sandbox fork",
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: "source-chat",
        assistantMessageId: "assistant-message-1",
        interviewBlockId: null,
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      tabId: "tab-1",
    };
    seed({ ...SEEDED, send: { request } });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 0 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(createChatCalls()).toEqual([]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.request,
    ).toEqual(request);

    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 1 },
    });
    expect(createChatCalls()).toEqual([]);
    fireEvent.click(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    );

    await waitForCreateChats(1);
    expect(createChatCalls()[0].clientHostId).toBe(SANDBOX_HOST);
    expect(createChatCalls()[0].input).toMatchObject({
      hostId: SANDBOX_HOST,
      title: request.title,
      forkSource: request.forkSource,
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
    ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(createChatCalls()).toHaveLength(1);
  });

  it("keeps its staged handoff after a checkpoint-publishing rejection and retries only after Retry", async () => {
    seed({
      ...SEEDED,
      send: {
        request: {
          kind: "fork",
          parentId: null,
          title: "Sandbox fork",
          forkSource: {
            boundary: "assistantMessage",
            sourceChatId: "source-chat",
            assistantMessageId: "assistant-message-1",
            interviewBlockId: null,
            carriedInterviews: "settled",
            sourceOwnerUserId: null,
          },
          tabId: "tab-1",
        },
      },
    });
    mocks.createChatError = new HostRpcError({
      code: "E_FORK_BOUNDARY_NOT_PUBLISHED",
      message: "Checkpoint is still publishing.",
      requestId: "request-1",
      method: "epic.createChat",
      fatalDetails: null,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      createdHostId: SANDBOX_HOST,
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "not-sent" },
    });
    expect(createChatCalls()).toHaveLength(1);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      delivery: null,
    });
    expect(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    ).toBeDefined();

    mocks.createChatError = null;
    fireEvent.click(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    );

    await waitForCreateChats(2);
    expect(createChatCalls()[1]?.input.chatId).toBe(
      createChatCalls()[0]?.input.chatId,
    );
  });

  it("replays an uncertain fork from its saved request after the stage is missing", async () => {
    const request = {
      kind: "fork" as const,
      parentId: null,
      title: "Sandbox fork",
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: "source-chat",
        assistantMessageId: "assistant-message-1",
        interviewBlockId: null,
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      tabId: "tab-1",
    };
    seed({ ...SEEDED, send: { request } });
    const create = Promise.withResolvers<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    try {
      await waitForCreateChats(1);
      const firstCalls = createChatCalls();
      if (!Object.hasOwn(firstCalls, 0)) {
        throw new Error("expected a fork create");
      }
      const firstInput = firstCalls[0].input;
      await act(async () => {
        create.reject(new Error("The reply was lost."));
        await create.promise.catch(() => undefined);
      });

      const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
      expect(dispatch.textContent).toContain(
        "Couldn't confirm the agent was created.",
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(createChatCalls()).toHaveLength(1);
      expect(
        screen.getByTestId("pending-sandbox-dispatch-retry"),
      ).toBeDefined();

      useStagedSandboxStore.getState().clear(SURFACE);
      await reloadPendingSandboxStores();
      mount();
      const reloadedDispatch = await screen.findByTestId(
        "pending-sandbox-dispatch",
      );
      expect(reloadedDispatch.textContent).toContain(
        "Couldn't confirm the agent was created.",
      );
      expect(createChatCalls()).toHaveLength(1);

      mocks.createChatDeferred = null;
      mocks.createChatError = null;
      fireEvent.click(screen.getByTestId("pending-sandbox-dispatch-retry"));

      await waitForCreateChats(2);
      expect(createChatCalls()[1]?.clientHostId).toBe(
        createChatCalls()[0]?.clientHostId,
      );
      expect(createChatCalls()[1]?.input).toEqual(firstInput);
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
        ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
      });
    } finally {
      await act(async () => {
        create.resolve({
          chatId: createChatCalls()[0]?.input.chatId ?? "cleanup-chat",
        });
        await create.promise.catch(() => undefined);
      });
    }
  });
});

describe("a terminal request handed to a staged sandbox", () => {
  it("persists its open-terminal intent and uses that gesture on the requested host", async () => {
    const sourceSurface = "modal-terminal-request";
    useStagedSandboxStore.getState().stage(sourceSurface, RESUME_TARGET);
    const sendId = handPendingSandboxSend({
      fromSurfaceKey: sourceSurface,
      epicId: "epic-1",
      request: { kind: "terminal" },
      content: MESSAGE_CONTENT,
      text: "",
      settings: PICKED_SETTINGS,
      epicConfirmed: true,
      now: Date.now(),
    });
    if (sendId === null) throw new Error("expected a staged terminal send");
    const surfaceKey = pendingSendSurfaceKey(sendId);
    expect.soft(readStagedSandbox(surfaceKey)?.openTerminal).toBe(true);
    const ready = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
    });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [ready];
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));

    mount();

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "open-terminal");
    });
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(
      SANDBOX_HOST,
    );
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(sendId);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(surfaceKey)).toBeNull();
  });

  it("recovers the open-terminal gesture for a rehydrated record without its intent flag", async () => {
    const sourceSurface = "rehydrated-terminal-request";
    useStagedSandboxStore.getState().stage(sourceSurface, RESUME_TARGET);
    const sendId = handPendingSandboxSend({
      fromSurfaceKey: sourceSurface,
      epicId: "epic-1",
      request: { kind: "terminal" },
      content: MESSAGE_CONTENT,
      text: "",
      settings: PICKED_SETTINGS,
      epicConfirmed: true,
      now: Date.now(),
    });
    if (sendId === null) throw new Error("expected a staged terminal send");
    const surfaceKey = pendingSendSurfaceKey(sendId);
    useStagedSandboxStore.getState().report(surfaceKey, {
      openTerminal: false,
    });
    expect(readStagedSandbox(surfaceKey)?.openTerminal).toBe(false);
    const ready = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
    });
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [ready];
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));

    mount();

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "open-terminal");
    });
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(JSON.stringify(mocks.openTile.mock.calls[0][0])).toContain(sendId);
    expect(mocks.openTile.mock.calls[0]?.[1]).toBe("automatic");
  });
});
