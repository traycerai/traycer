import {
  recordSetupRead,
  nextListRead,
  setupFor,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
// Load the shared boundary mocks before importing the components under test.
import {
  toastSpies,
  chatSettingsWrite,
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
  settleAsyncWork,
  NEW_TARGET,
  RESUME_TARGET,
  START_TARGET,
  TEAM_TARGET,
  answerHost,
  answerReadySettings,
  answerSettingsUnsupported,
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
  mountDroppableStrip,
  mountWithoutTask,
  mountInChat,
  waitForCreateChats,
  createChatCalls,
  composerStages,
  expectOnlyTheRecordWritten,
  listAnswers,
  deferred,
  resolvePendingCreate,
  installImmediateExclusiveLocks,
  installLocksAndHydrateComposer,
  expectSendRecovered,
  CREDITS_REFUSED,
  flattenKeys,
  sendOf,
  reloadPendingSandboxStores,
  userSignedIn,
  replaceSameUserSessionFamily,
  chosenSignInForTests,
  deliveryLines,
  expectDeliveredLine,
  readListAnsweringAfter,
} from "./pending-sandbox-send-fixture";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
// After the fixture, whose `sonner` mock this reads.
import { toast, type ExternalToast } from "sonner";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { SandboxCancelWakeFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";

import {
  canvasDraftKey,
  readWindowCanvasRecords,
} from "@/stores/composer/composer-canvas-persistence";
import { writeTransferDraft } from "@/lib/drafts/__tests__/chat-transfer-draft.fixture";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { providerProfile } from "@/components/chat/fallback/__tests__/fallback-fixtures";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  pinProfile,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";

import {
  createMessageSessionHarness,
  type MessageSessionChatView,
  EMPTY_CHAT_RECORD,
  type MessageSessionHarness,
} from "./message-session-harness";
import {
  agentOf,
  type KeptPick,
  readKeptPicks,
  useKeptPicksStore,
} from "@/stores/composer/kept-picks-store";

import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  CHAT_NOT_CHECKED_CODE,
  type ChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { chatPowersNotice } from "@/lib/bots-in-tasks/chat-powers";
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
import { AGENT_CHAT_NOTICE } from "@/lib/bots-in-tasks/chat-powers";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { untilClockless } from "@/__tests__/until-clockless";
import { appLogger } from "@/lib/logger";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import {
  isDraftBlobConfirmed,
  resetDraftBlobTransportForTests,
} from "@/lib/drafts/draft-blob-transport";
import { HANDOFF_IMAGE_RESOLUTION_TIMEOUT_MS } from "@/lib/drafts/unrecorded-prompt-handoff";
import { hostQueryKeys } from "@/lib/query-keys";
import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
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

import { z } from "zod";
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
  returnPendingSandboxMessage,
  returnPendingSandboxSend,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxSendToDraft,
  pendingSandboxRecoveryDraftId,
} from "@/lib/sandboxes/pending-sandbox-send";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

import { useAuthStore } from "@/stores/auth/auth-store";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import * as harnessCatalog from "@/hooks/harnesses/use-gui-harness-catalog";
import * as providersListQuery from "@/hooks/providers/use-providers-list-query";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { FloorEnforcingMessenger } from "@/hooks/config/__tests__/floor-enforcing-messenger";
import * as epicChatMutations from "@/hooks/epic/use-epic-chat-mutations";
import * as hostClients from "@/hooks/host/use-host-client-for-host-id";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxFailure,
} from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  readNewConversationAnnotations,
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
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
import type { ListGuiHarnessesResponse } from "@traycer/protocol/host/index";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";

import {
  composerSurfaceKey,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";

import { persistKey, STORE_KEYS } from "@/lib/persist";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  afterPhoneDraftSave,
  pendingPhoneDraftWrite,
} from "@/lib/persist/phone-draft-commits";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import {
  phoneDraftLifetimeKey,
  phoneDraftRowKey,
} from "@/lib/persist/phone-draft-journal";
import { isRecord } from "@/lib/editor/prosemirror-json";

import { PendingSandboxSendsDriver } from "../pending-sandbox-sends-driver";
import {
  PendingSandboxSendStrip,
  SandboxReadyLineForChat,
} from "../pending-sandbox-sends";
import { usePreparingDeliveries } from "../preparing-deliveries";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";

import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { stagedRunActive } from "@/lib/sandboxes/staged-sandbox-run";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";

import { v5 as uuidv5 } from "uuid";
import { getEpicTerminalDurableCreateJobsSnapshot } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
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
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";

import { useFirstMessageDefaultProfileId } from "@/hooks/providers/use-first-message-default-profile-id";
import { DEFAULT_ACCOUNT_SETTLE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";

function mountDriverOn(client: QueryClient) {
  return render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
}

async function waitForAccountDelivery() {
  await waitFor(() =>
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery?.chatId,
    ).toEqual(expect.any(String)),
  );
}

type ListHarnesses = () =>
  | Promise<ListGuiHarnessesResponse>
  | ListGuiHarnessesResponse;
type ListProviders = (
  params: RequestOfMethod<HostRpcRegistry, "providers.list">,
) => Promise<ProvidersListResponse> | ProvidersListResponse;

function codexCatalogClient(
  listHarnesses: ListHarnesses,
  listProviders: ListProviders,
) {
  const invalidationClient = new QueryClient();
  onTestFinished(() => invalidationClient.clear());
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestId += 1;
      return `held-read-${String(requestId)}`;
    },
    handlers: {
      "agent.gui.listHarnesses": listHarnesses,
      "providers.list": listProviders,
    },
  });
  const endpoint = { ...mockLocalHostEntry, hostId: SANDBOX_HOST };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(invalidationClient),
    findHostById: (hostId) => (hostId === SANDBOX_HOST ? endpoint : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: "user-1", username: "user-1", providerHandle: null },
      origin: "renderer",
      bearerToken: "synthetic",
    }),
  );
  const client = spine.createRequester(endpoint);
  return { client, messenger };
}

async function mountWithCodexCatalog(
  phase: "creating" | "handoff",
  send: Partial<PendingSandboxSend>,
  listHarnesses: ListHarnesses,
  listProviders: ListProviders,
): Promise<MockHostMessenger<HostRpcRegistry>> {
  seed({ ...SEEDED, phase, send });
  if (phase === "creating")
    useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
  const messenger = await installCodexCatalog(listHarnesses, listProviders);
  mount();
  return messenger;
}

async function installCodexCatalog(
  listHarnesses: ListHarnesses,
  listProviders: ListProviders,
) {
  answerHost(SANDBOX_HOST, CODEX_READY);
  const { client, messenger } = codexCatalogClient(
    listHarnesses,
    listProviders,
  );
  const resolveClient = hostClients.useHostClientForHostId;
  const byHost = vi
    .spyOn(hostClients, "useHostClientForHostId")
    .mockImplementation((hostId) =>
      hostId === SANDBOX_HOST ? client : resolveClient(hostId),
    );
  onTestFinished(() => byHost.mockRestore());
  const actual = await vi.importActual<typeof harnessCatalog>(
    "@/hooks/harnesses/use-gui-harness-catalog",
  );
  const harnessQuery = vi
    .spyOn(harnessCatalog, "useGuiHarnessesQueryForClient")
    .mockImplementation(function useCatalog(original, activity) {
      return actual.useGuiHarnessesQueryForClient(
        original === null ? null : client,
        activity,
      );
    });
  onTestFinished(() => harnessQuery.mockRestore());
  const actualProviders = await vi.importActual<typeof providersListQuery>(
    "@/hooks/providers/use-providers-list-query",
  );
  const providerQuery = vi
    .spyOn(providersListQuery, "useProvidersListForClient")
    .mockImplementation(function useProviders(_original, activity) {
      return actualProviders.useProvidersListForClient(client, activity);
    });
  onTestFinished(() => providerQuery.mockRestore());
  return messenger;
}

async function advanceReadinessClock(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function codexProviders(installed: boolean): ProvidersListResponse {
  return {
    providers: [
      providerRow(
        "codex",
        installed
          ? { status: "installed" }
          : { status: "downloading", percent: 40 },
      ),
    ],
    native: null,
  };
}

function codexCatalog(ready: boolean): ListGuiHarnessesResponse {
  return {
    harnesses: [
      harnessRow("codex", {
        available: ready,
        availabilityPending: !ready,
      }),
      harnessRow("claude", { available: true }),
    ],
  };
}

const FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE: Partial<PendingSandboxSend> = {
  accountFollowsDefault: true,
  settings: { ...PICKED_SETTINGS, profileId: "source-only" },
};

const WORK_PROFILE = pinProfile({
  profileId: "work",
  label: "Work",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});

function waitingCodexList(
  mode: "no-home" | "admitted" | "alias",
): ProvidersListResponse {
  const pending = codexOnlyAccounts(true, true);
  const id = mode === "alias" ? "canonical" : "work";
  return {
    ...pending,
    profileRecordsEnvironmentId: PERSONAL_ENVIRONMENT_ID,
    providers: pending.providers.map((row) => ({
      ...row,
      profiles: row.profiles.map((profile) => ({
        ...profile,
        profileId: id,
        environmentProfileId: id,
        aliases: mode === "alias" ? ["work"] : [],
        presence:
          mode === "admitted"
            ? { kind: "admitted", bindingVersion: 1 }
            : { kind: "no-home" },
      })),
    })),
  };
}

function codexOnlyAccounts(
  authPending: boolean,
  folderPending: boolean,
): ProvidersListResponse {
  const profile = folderPending
    ? {
        ...WORK_PROFILE,
        auth: { ...WORK_PROFILE.auth, status: "unknown" as const },
        presence: { kind: "no-home" as const },
      }
    : WORK_PROFILE;
  return {
    native: null,
    providers: [
      {
        ...providerRow("codex", { status: "installed" }),
        auth: {
          status: authPending ? "unknown" : "unauthenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        authPending,
        profiles: [profile],
      },
    ],
  };
}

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

  it("returns the picker after cancelling the message with the pane still empty", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        phase: "creating",
      });
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "timed-out", step: "booting" },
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

  it("delivers to a host that answers the settings read as unsupported, as main does", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    answerSettingsUnsupported();
    mount();

    await waitForCreateChats(1);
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

  it.each(["timeout", "held-stop", "uncertain-dispatch"] as const)(
    "keeps the picker suppressed for a %s with no definite outcome",
    async (outcome) => {
      seed({ ...SEEDED, send: { stopRequested: outcome === "held-stop" } });
      if (outcome === "uncertain-dispatch") {
        answerHost(SANDBOX_HOST, CODEX_READY);
        mocks.createChatError = new Error("connection lost");
      } else {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure:
            outcome === "timeout"
              ? { kind: "timed-out", step: "booting" }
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

function expectPlacedTerminal(
  sendId: string,
  provenance: "user" | "automatic",
): void {
  const name = `pending-sandbox-send:${sendId}`;
  const terminalId = `term-${uuidv5(`${name}:terminal`, uuidv5.URL)}`;
  expect(mocks.openTile.mock.calls).toMatchObject([
    [
      {
        node: {
          type: "terminal",
          authority: "host",
          hostId: SANDBOX_HOST,
          id: terminalId,
          instanceId: uuidv5(`${name}:terminal-tile`, uuidv5.URL),
          legacyFallback: { cwd: "/home/sandbox" },
        },
        target: { tabId: "tab-1" },
        gesture: "explicit",
        source: "direct_ui",
      },
      provenance,
    ],
  ]);
  expect(getEpicTerminalDurableCreateJobsSnapshot()).toMatchObject([
    {
      status: "accepted",
      request: {
        hostId: SANDBOX_HOST,
        terminalId,
        epicId: "epic-1",
        cwd: "/home/sandbox",
      },
    },
  ]);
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

  describe.each(["fork", "chat"] as const)(
    "an older sandbox receiving a Traycer %s",
    (kind) => {
      it.each(["different payer", "same payer", "unnamed", "team sandbox"])(
        "keeps the intended payer with %s",
        async (scenario) => {
          const settings = {
            ...PICKED_SETTINGS,
            harnessId: "traycer" as const,
            profileId:
              scenario === "unnamed"
                ? null
                : "traycer:team:" + ACME_ACCOUNT.teamId,
          };
          const error = vi.spyOn(toast, "error");
          onTestFinished(() => error.mockRestore());
          const prior = useAccountContextStore.getState().accountContext;
          onTestFinished(() => {
            useAccountContextStore.setState({ accountContext: prior });
          });
          const personal = { type: "PERSONAL" } as const;
          useAccountContextStore.setState({
            accountContext: scenario === "same payer" ? ACME_ACCOUNT : personal,
          });
          seed({
            ...SEEDED,
            target: scenario === "team sandbox" ? TEAM_TARGET : NEW_TARGET,
            send: { ...SEND_BY_KIND[kind], settings },
          });
          recordNegotiatedHostManifest(SANDBOX_HOST, {
            "providers.list": { major: 10, minor: 25 },
            "epic.createChat": { major: 1, minor: 8 },
          });
          answerHost(SANDBOX_HOST, {
            harnesses: [harnessRow("traycer", {})],
            providers: [
              providerRow("traycer", { status: "installed" }),
              opencodeProviderRow({ status: "installed" }, {}),
            ],
          });
          mount();
          if (scenario === "different payer") {
            const line = await screen.findByTestId("sandbox-refusal-line");
            expect(
              within(line).getByRole("button", { name: "Retry" }),
            ).toBeDefined();
            expect(toast.error).toHaveBeenCalledWith(
              "That computer cannot use the account this chat pays with. Update Traycer on it, or choose another computer.",
            );
            expect(
              usePendingSandboxSendStore.getState().sends[SEND_ID],
            ).toMatchObject({ settings, request: { kind } });
            expect(createChatCalls()).toEqual([]);
            return;
          }
          await waitForCreateChats(1);
          const { input } = createChatCalls()[0];
          expect(input.settings).toMatchObject({
            harnessId: "traycer",
            profileId: null,
          });
          if (kind === "fork")
            expect(input.forkSource).toEqual(FORK_REQUEST.forkSource);
          else
            expect(input.initialMessage).toMatchObject({
              accountContext: scenario === "unnamed" ? personal : ACME_ACCOUNT,
            });
        },
      );
    },
  );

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

  it("stops fast pending-Codex refreshes at the 45-second window", async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      const requestTimes: number[] = [];
      await mountWithCodexCatalog(
        "handoff",
        {},
        () => {
          requestTimes.push(Date.now() - startedAt);
          return codexCatalog(false);
        },
        () => codexProviders(true),
      );

      // A regular poll at 44 s can still schedule a 500 ms follow-up.
      // Its answer cannot schedule another one at the 45 s cutoff.
      await advanceReadinessClock(44_001);
      await advanceReadinessClock(500);
      await advanceReadinessClock(1_500);
      expect(requestTimes.filter((time) => time > 44_000)).toEqual([
        44_500, 46_000,
      ]);
      expect(createChatCalls()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not run the pending-Codex fast read after the document becomes hidden", async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      const requestTimes: number[] = [];
      await mountWithCodexCatalog(
        "handoff",
        {},
        () => {
          requestTimes.push(Date.now() - startedAt);
          return codexCatalog(false);
        },
        () => codexProviders(true),
      );
      await advanceReadinessClock(100);
      act(() => __setBrowserDocumentHiddenForTests(true));
      await advanceReadinessClock(150);

      expect(requestTimes).toEqual([0]);
      expect(createChatCalls()).toEqual([]);
    } finally {
      act(() => __setBrowserDocumentHiddenForTests(false));
      vi.useRealTimers();
    }
  });

  it("leaves a failed pending-Codex read to ordinary polling", async () => {
    vi.useFakeTimers();
    try {
      const failRefresh = deferred<void>();
      const startedAt = Date.now();
      const requestTimes: number[] = [];
      await mountWithCodexCatalog(
        "handoff",
        {},
        async () => {
          requestTimes.push(Date.now() - startedAt);
          if (requestTimes.length === 2) {
            await failRefresh.promise;
            throw new Error("catalog read failed");
          }
          return codexCatalog(false);
        },
        () => codexProviders(true),
      );

      await advanceReadinessClock(251);
      await act(async () => {
        failRefresh.resolve();
        await vi.advanceTimersByTimeAsync(1);
      });
      await advanceReadinessClock(500);
      expect(requestTimes).toEqual([0, 250]);
      expect(createChatCalls()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a slow pending Codex read alive across the two-second held-send poll", async () => {
    vi.useFakeTimers();
    try {
      const slowRead = deferred<ListGuiHarnessesResponse>();
      const requestTimes: number[] = [];
      await mountWithCodexCatalog(
        "handoff",
        {},
        () => {
          requestTimes.push(Date.now());
          return requestTimes.length === 2
            ? slowRead.promise
            : codexCatalog(false);
        },
        () => codexProviders(true),
      );
      await advanceReadinessClock(2_000);
      expect(createChatCalls()).toEqual([]);
      const refreshAt = requestTimes.at(1);
      if (refreshAt === undefined)
        throw new Error("expected a catalog refresh");
      await advanceReadinessClock(refreshAt + 3_000 - Date.now());
      await act(async () => {
        slowRead.resolve(codexCatalog(true));
        await slowRead.promise;
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(createChatCalls()).toMatchObject([
        { input: { settings: { harnessId: "codex" } } },
      ]);
      expect(requestTimes).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechecks pending Codex after 250 ms when it became ready after 100 ms", async () => {
    vi.useFakeTimers();
    try {
      const { lines } = deliveryLines();
      const start = Date.now();
      const requestTimes: number[] = [];
      let ready = false;
      await mountWithCodexCatalog(
        "handoff",
        {},
        () => {
          requestTimes.push(Date.now() - start);
          return codexCatalog(ready);
        },
        () => codexProviders(true),
      );
      await advanceReadinessClock(100);
      ready = true;
      await advanceReadinessClock(700);
      expect(requestTimes).toEqual([0, 250]);
      expect(createChatCalls()).toMatchObject([
        { input: { settings: { harnessId: "codex" } } },
      ]);
      expect(lines()[0]).toMatchObject({
        agentRelease: "executable",
        hintAttempts: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechecks only providers.list while the selected Codex pack is downloading", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const harnessTimes: number[] = [];
      const providerTimes: number[] = [];
      let installed = false;
      await mountWithCodexCatalog(
        "handoff",
        {},
        () => {
          harnessTimes.push(Date.now() - start);
          return codexCatalog(true);
        },
        () => {
          providerTimes.push(Date.now() - start);
          return codexProviders(installed);
        },
      );
      await advanceReadinessClock(100);
      expect(createChatCalls()).toEqual([]);
      installed = true;
      await advanceReadinessClock(200);
      expect(providerTimes).toEqual([0, 250]);
      expect(harnessTimes).toEqual([0]);
      expect(createChatCalls()).toMatchObject([
        { input: { settings: { harnessId: "codex" } } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["no-home", "admitted", "alias", "10.23"] as const)(
    "counts hints on the existing account polls for %s",
    async (mode) => {
      vi.useFakeTimers();
      try {
        const { lines, spend } = deliveryLines();
        mocks.listReadSentAt = Date.now();
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "epic.createChat": { major: 1, minor: 2 },
          "providers.list": { major: 10, minor: mode === "10.23" ? 23 : 24 },
        });
        const answer = waitingCodexList(mode === "10.23" ? "no-home" : mode);
        const hints: (string | undefined)[] = [];
        await mountWithCodexCatalog(
          "handoff",
          {
            accountFollowsDefault: true,
            settings: { ...PICKED_SETTINGS, profileId: "work" },
          },
          () => codexCatalog(true),
          (params) => {
            if ("onlyProvider" in params && params.onlyProvider === "codex")
              hints.push(
                "waitingProfileId" in params
                  ? params.waitingProfileId
                  : undefined,
              );
            return answer;
          },
        );
        await advanceReadinessClock(100);
        spend(2_000);
        await advanceReadinessClock(4_100);
        expect(createChatCalls()).toEqual([]);
        expect(hints).toEqual([
          mode === "10.23" ? undefined : "work",
          mode === "no-home" ? "work" : undefined,
          undefined,
        ]);
        await advanceReadinessClock(1_000);
        await advanceReadinessClock(1);
        mocks.listReadSentAt = Date.now();
        answerSandboxRows(mocks.sandboxes, Date.now());
        await advanceReadinessClock(100);
        const settings = { profileId: "work" };
        expect(createChatCalls()).toMatchObject([
          {
            issueGuarded: true,
            input: { settings, initialMessage: { settings } },
          },
        ]);
        expect(lines()).toHaveLength(1);
        expect(lines()[0]).toMatchObject({
          agentRelease: "expiry",
          hintAttempts: hints.filter(Boolean).length,
        });
        if (mode !== "10.23") expect(lines()[0]).toHaveProperty("hint1Ms");
        if (mode === "no-home") {
          expect(lines()[0]).toHaveProperty("hint2Ms");
          expectDeliveredLine(lines()[0], SEND_ID);
        } else expect(lines()[0]).not.toHaveProperty("hint2Ms");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    "scoped success",
    "full success",
    "tied login",
    "tied environment",
  ] as const)(
    "omits the repeat on conflicting evidence at dispatch (%s)",
    async (change) => {
      vi.useFakeTimers();
      const queries = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "providers.list": { major: 10, minor: 24 },
        });
        const { useProvidersListForClient } = await vi.importActual<
          typeof providersListQuery
        >("@/hooks/providers/use-providers-list-query");
        const pending = waitingCodexList("no-home");
        const admitted = waitingCodexList("admitted");
        const login: ProvidersListResponse = {
          ...admitted,
          providers: admitted.providers.map((row) => ({
            ...row,
            authPending: false,
            profiles: row.profiles.map((profile) => ({
              ...profile,
              auth: WORK_PROFILE.auth,
            })),
          })),
        };
        const first = deferred<ProvidersListResponse>();
        const later = deferred<ProvidersListResponse>();
        const scoped: RequestOfMethod<HostRpcRegistry, "providers.list">[] = [];
        let fullReads = 0;
        const { client } = codexCatalogClient(
          () => codexCatalog(true),
          (params) => {
            if ("onlyProvider" in params && params.onlyProvider === "codex") {
              scoped.push(params);
              return scoped.length === 1 ? first.promise : later.promise;
            }
            fullReads += 1;
            return fullReads === 1 ? pending : later.promise;
          },
        );
        const attempts = vi.fn();
        const { result, unmount } = renderHook(
          () => {
            const full = useProvidersListForClient(client, {
              enabled: true,
              subscribed: true,
            });
            const account = useFirstMessageDefaultProfileId({
              requestId: SEND_ID,
              pendingSandbox: {
                opening: null,
                hintBuilt: attempts,
                fullEntryHash: full.entryHash,
              },
              active: true,
              client,
              hostId: SANDBOX_HOST,
              harnessId: "codex",
              profileId: "work",
              accountFollowsDefault: true,
              providers: full.data,
              providerUpdatedAt: full.dataUpdatedAt,
              harnesses: CODEX_READY.harnesses,
              catalogUpdatedAt: 0,
            });
            return { account, full };
          },
          {
            wrapper: ({ children }) => (
              <QueryClientProvider client={queries}>
                {children}
              </QueryClientProvider>
            ),
          },
        );
        const scope = hostQueryKeys.methodScope(SANDBOX_HOST, "providers.list");
        const scopedQuery = () =>
          queries.getQueryCache().find({
            queryKey: scope,
            exact: false,
            predicate: (query) => query.queryKey.at(-1) === SEND_ID,
          });
        const refresh = () => rereadMountedQueries(queries, scope);
        if (change === "scoped success") {
          await advanceReadinessClock(101);
          expect(result.current.full.data).toEqual(pending);
          // Re-read from the success notification, before React commits this answer.
          const named = scopedQuery();
          const stop = queries.getQueryCache().subscribe((event) => {
            if (
              event.type === "updated" &&
              event.action.type === "success" &&
              event.query === named
            ) {
              stop();
              void refresh();
            }
          });
          first.resolve(login);
        } else if (change === "full success") {
          first.resolve(pending);
          await advanceReadinessClock(101);
          const full = queries
            .getQueryCache()
            .get(result.current.full.entryHash);
          if (!full) throw new Error("Missing full list");
          act(() => {
            queries.setQueryData(full.queryKey, login);
            void refresh();
          });
        } else {
          first.resolve(
            change === "tied login"
              ? login
              : { ...pending, profileRecordsEnvironmentId: "other" },
          );
          await advanceReadinessClock(100);
          expect(scopedQuery()?.state.dataUpdatedAt).toBe(
            result.current.full.dataUpdatedAt,
          );
          // The full list still wins for selection.
          expect(result.current.account.waiting).toBe(true);
          void refresh();
        }
        await advanceReadinessClock(100);
        expect(fullReads).toBe(2);
        expect(scoped).toEqual([
          { native: null, onlyProvider: "codex", waitingProfileId: "work" },
          { native: null, onlyProvider: "codex" },
        ]);
        expect(attempts.mock.calls).toEqual([[1]]);
        unmount();
      } finally {
        queries.clear();
        vi.useRealTimers();
      }
    },
  );

  it("vetoes a repeat on newer scoped evidence and stops refreshing after expiry", async () => {
    vi.useFakeTimers();
    const queries = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    try {
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "providers.list": { major: 10, minor: 24 },
      });
      const pending = waitingCodexList("no-home");
      const attempts = vi.fn();
      const fullAt = Date.now() - 1;
      const queryKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        SANDBOX_HOST,
        "providers.list",
        { native: null },
      );
      queries.setQueryData(queryKey, pending, { updatedAt: fullAt });
      const fullEntryHash = queries.defaultQueryOptions({ queryKey }).queryHash;
      const read = vi
        .fn(
          (_params: RequestOfMethod<HostRpcRegistry, "providers.list">) =>
            pending,
        )
        .mockReturnValueOnce(waitingCodexList("admitted"));
      const { client } = codexCatalogClient(() => codexCatalog(true), read);
      const { result, unmount, rerender } = renderHook(
        (sandbox: boolean) =>
          useFirstMessageDefaultProfileId({
            requestId: sandbox ? SEND_ID : "landing",
            ...(sandbox
              ? {
                  pendingSandbox: {
                    opening: null,
                    hintBuilt: attempts,
                    fullEntryHash,
                  },
                }
              : {}),
            active: true,
            client,
            hostId: SANDBOX_HOST,
            harnessId: "codex",
            profileId: "work",
            accountFollowsDefault: true,
            providers: pending,
            providerUpdatedAt: fullAt,
            harnesses: CODEX_READY.harnesses,
            catalogUpdatedAt: 0,
          }),
        {
          initialProps: true,
          wrapper: ({ children }) => (
            <QueryClientProvider client={queries}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
      await advanceReadinessClock(100);
      expect(result.current.waiting).toBe(true);
      await act(async () => {
        await queries.invalidateQueries();
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect(attempts.mock.calls).toEqual([[1]]);
      await advanceReadinessClock(100);
      await act(async () => {
        await queries.invalidateQueries();
      });
      expect(attempts.mock.calls).toEqual([[1], [2]]);
      await advanceReadinessClock(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 200);
      expect(result.current.waiting).toBe(false);
      await act(async () => {
        await queries.invalidateQueries();
      });
      expect(read).toHaveBeenCalledTimes(3);
      // A new request without the sandbox opt-in keeps the composer's single hint.
      rerender(false);
      await advanceReadinessClock(100);
      await act(async () => {
        await queries.invalidateQueries();
      });
      expect(read.mock.calls.slice(3)).toEqual([
        [{ native: null, onlyProvider: "codex", waitingProfileId: "work" }],
        [{ native: null, onlyProvider: "codex" }],
      ]);
      unmount();
    } finally {
      queries.clear();
      vi.useRealTimers();
    }
  });

  it.each([
    "same account",
    "checking sign-in",
    "signed out",
    "later choice",
    "disabled",
    "removed",
  ] as const)(
    "checks the named folder beside a held full list (%s)",
    async (choice) => {
      vi.useFakeTimers();
      const { lines } = deliveryLines();
      const memory = useComposerHarnessMemoryStore.getState();
      try {
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "epic.createChat": { major: 1, minor: 2 },
          "providers.list": { major: 10, minor: 24 },
        });
        const full = deferred<ProvidersListResponse>();
        const named = deferred<ProvidersListResponse>();
        const checking = choice === "checking sign-in";
        const pending = codexOnlyAccounts(checking, true);
        const admitted = { kind: "admitted", bindingVersion: 1 } as const;
        const first = checking
          ? {
              ...pending,
              providers: pending.providers.map((row) => ({
                ...row,
                profiles: row.profiles.map((profile) => ({
                  ...profile,
                  presence: admitted,
                })),
              })),
            }
          : pending;
        let fullReads = 0;
        let namedReads = 0;
        await mountWithCodexCatalog(
          "handoff",
          {
            accountFollowsDefault: true,
            settings: { ...PICKED_SETTINGS, profileId: "work" },
          },
          () => ({
            harnesses: [
              ...CODEX_READY.harnesses,
              harnessRow("traycer", { enabled: true, available: true }),
            ],
          }),
          (params) => {
            if ("onlyProvider" in params && params.onlyProvider === "codex") {
              namedReads += 1;
              return namedReads === 1 ? first : named.promise;
            }
            fullReads += 1;
            return fullReads === 1 ? first : full.promise;
          },
        );
        await advanceReadinessClock(100);
        expect(createChatCalls()).toEqual([]);
        await advanceReadinessClock(2_000);
        expect(fullReads).toBe(2);
        if (choice === "later choice")
          act(() => memory.recordExplicitProfilePick("codex", "other"));
        const ready: ProvidersListResponse = {
          ...first,
          providers: first.providers.map((row) => ({
            ...row,
            authPending: false,
            profiles: [{ ...WORK_PROFILE, presence: admitted }],
          })),
        };
        const other = { ...WORK_PROFILE, profileId: "other" };
        const alternate = {
          ...ready,
          providers: ready.providers.map((row) => ({
            ...row,
            profiles: [other],
          })),
        };
        if (choice === "signed out") {
          named.resolve({
            ...ready,
            providers: ready.providers.map((row) => ({
              ...row,
              profiles: row.profiles.map((profile) => ({
                ...profile,
                auth: { ...profile.auth, status: "unauthenticated" as const },
              })),
            })),
          });
        } else if (choice === "removed") {
          named.resolve({
            ...alternate,
            removedProfiles: [
              removedEntry({
                providerId: "codex",
                profileId: "work",
                aliases: [],
              }),
            ],
          });
        } else if (choice === "disabled") {
          named.resolve({
            ...ready,
            providers: ready.providers.map((row) => ({
              ...row,
              profiles: [{ ...WORK_PROFILE, enabled: false }, other],
            })),
          });
        } else {
          named.resolve(ready);
        }
        await advanceReadinessClock(10);
        if (choice === "same account" || checking) {
          expect(lines()[0]).toMatchObject({
            agentRelease: "account-positive",
            hintAttempts: 1,
          });
          expect(createChatCalls()).toMatchObject([
            {
              issueGuarded: true,
              input: {
                settings: { profileId: "work" },
                initialMessage: { settings: { profileId: "work" } },
              },
            },
          ]);
        } else {
          expect(createChatCalls()).toEqual([]);
        }
        expect(namedReads).toBe(2);
        full.resolve(
          choice === "disabled" || choice === "removed"
            ? alternate
            : {
                ...ready,
                providers: ready.providers.map((row) => ({
                  ...row,
                  profiles: [WORK_PROFILE, other],
                })),
              },
        );
        await advanceReadinessClock(10);
        const expected =
          choice === "same account" || checking || choice === "signed out"
            ? "work"
            : "other";
        expect(createChatCalls()).toMatchObject([
          {
            input: {
              settings: { profileId: expected },
              initialMessage: { settings: { profileId: expected } },
            },
          },
        ]);
      } finally {
        act(() => {
          useComposerHarnessMemoryStore.setState({
            lastExplicitProfileByHarness: memory.lastExplicitProfileByHarness,
          });
        });
        vi.useRealTimers();
      }
    },
  );

  it.each([0, 100])(
    "keeps the full list when it answers %i ms after the ready scoped row",
    async (lag) => {
      vi.useFakeTimers();
      try {
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "epic.createChat": { major: 1, minor: 2 },
          "providers.list": { major: 10, minor: 24 },
        });
        const catalog = deferred<ListGuiHarnessesResponse>();
        const full = deferred<ProvidersListResponse>();
        const nextFull = deferred<ProvidersListResponse>();
        let reads = 0;
        await mountWithCodexCatalog(
          "handoff",
          {
            accountFollowsDefault: true,
            settings: { ...PICKED_SETTINGS, profileId: "work" },
          },
          () => catalog.promise,
          (params) => {
            if ("onlyProvider" in params && params.onlyProvider === "codex")
              return codexOnlyAccounts(false, false);
            reads += 1;
            return reads === 1 ? full.promise : nextFull.promise;
          },
        );
        await advanceReadinessClock(lag);
        full.resolve(codexOnlyAccounts(false, true));
        await advanceReadinessClock(100);
        catalog.resolve({
          harnesses: [
            ...CODEX_READY.harnesses,
            harnessRow("traycer", { enabled: true, available: true }),
          ],
        });
        await advanceReadinessClock(100);
        expect(createChatCalls()).toEqual([]);
        await advanceReadinessClock(2_100);
        expect(createChatCalls()).toMatchObject([
          { input: { settings: { profileId: "work" } } },
        ]);
        nextFull.resolve(codexOnlyAccounts(false, false));
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("uses Codex's filtered provider row without waiting for the full list", async () => {
    vi.useFakeTimers();
    try {
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 2 },
        "providers.list": { major: 10, minor: 23 },
      });
      const fullList = deferred<ProvidersListResponse>();
      let fullListReads = 0;
      const messenger = await mountWithCodexCatalog(
        "handoff",
        FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE,
        () => ({
          harnesses: [
            ...CODEX_READY.harnesses,
            harnessRow("traycer", { enabled: true, available: true }),
          ],
        }),
        (params) => {
          if ("onlyProvider" in params && params.onlyProvider === "codex")
            return codexOnlyAccounts(false, false);
          fullListReads += 1;
          return fullList.promise;
        },
      );
      await advanceReadinessClock(100);

      expect(fullListReads).toBeGreaterThan(0);
      expect(messenger.calls).toContainEqual(
        expect.objectContaining({
          method: "providers.list",
          params: {
            native: null,
            onlyProvider: "codex",
            expectedEnvironmentId: PERSONAL_ENVIRONMENT_ID,
          },
        }),
      );
      expect(createChatCalls()).toMatchObject([
        {
          input: {
            settings: { ...PICKED_SETTINGS, profileId: "work" },
            initialMessage: {
              settings: { ...PICKED_SETTINGS, profileId: "work" },
            },
          },
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the selected account lookup while applying, scoped to the current environment, without dispatching early", async () => {
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
      "agent.gui.listHarnesses": { major: 1, minor: 0 },
      "providers.list": { major: 10, minor: 24 },
    });
    const requests: RequestOfMethod<HostRpcRegistry, "providers.list">[] = [];
    await mountWithCodexCatalog(
      "creating",
      {
        accountFollowsDefault: true,
        settings: { ...PICKED_SETTINGS, profileId: "work" },
      },
      () => codexCatalog(true),
      (params) => {
        requests.push(params);
        return "onlyProvider" in params
          ? waitingCodexList("no-home")
          : codexOnlyAccounts(false, false);
      },
    );
    await waitFor(() =>
      expect(requests[0]).toHaveProperty("onlyProvider", "codex"),
    );

    expect(requests).toEqual([
      {
        native: null,
        onlyProvider: "codex",
        waitingProfileId: "work",
        expectedEnvironmentId: PERSONAL_ENVIRONMENT_ID,
      },
    ]);
    expect(createChatCalls()).toEqual([]);

    act(() => {
      useStagedSandboxStore
        .getState()
        .report(SURFACE, { phase: "handoff", step: "delivering" });
    });
    await waitForAccountDelivery();
    expect(createChatCalls()).toHaveLength(1);
    expect(requests.slice(1)).toEqual([{ native: null }]);
  });

  it.each(["session family", "setup admission"] as const)(
    "replaces a held account read when only the %s changes",
    async (change) => {
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 2 },
        "providers.list": { major: 10, minor: 23 },
      });
      const old = deferred<ProvidersListResponse>();
      const fresh = deferred<ProvidersListResponse>();
      const full = deferred<ProvidersListResponse>();
      let answer = old;
      const asked = new Set<Promise<ProvidersListResponse>>();
      await mountWithCodexCatalog(
        "handoff",
        FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE,
        () => ({
          harnesses: [
            ...CODEX_READY.harnesses,
            harnessRow("traycer", { enabled: true, available: true }),
          ],
        }),
        (params) => {
          if (!("onlyProvider" in params)) return full.promise;
          asked.add(answer.promise);
          return answer.promise;
        },
      );
      await waitFor(() => expect(asked.has(old.promise)).toBe(true));
      answer = fresh;
      const chosen = chosenSignInForTests();
      const before = setupFor(SANDBOX_HOST);
      const sameRow = before?.report;
      if (!sameRow) throw new Error("Missing setup admission");
      if (change === "session family") {
        const next = `replacement-${chosen.sessionFamily}`;
        replaceSameUserSessionFamily(next);
        expect(chosenSignInForTests()).toEqual({
          ...chosen,
          sessionFamily: next,
        });
        expect(setupFor(SANDBOX_HOST)).toBe(before);
      } else {
        act(() => {
          recordSetupRead([], nextListRead());
          recordSetupRead([sameRow], nextListRead());
        });
        expect(setupFor(SANDBOX_HOST)?.report).toBe(sameRow);
        expect(setupFor(SANDBOX_HOST)?.stamp).not.toBe(before.stamp);
        expect(chosenSignInForTests()).toEqual(chosen);
      }
      await act(async () => {
        const prior = codexOnlyAccounts(false, false);
        old.resolve({
          ...prior,
          providers: prior.providers.map((provider) => ({
            ...provider,
            profiles: [{ ...WORK_PROFILE, profileId: "previous" }],
          })),
        });
        await old.promise;
      });
      await waitFor(() => expect(asked.has(fresh.promise)).toBe(true));
      expect(createChatCalls()).toEqual([]);
      fresh.resolve(codexOnlyAccounts(false, false));
      await waitForAccountDelivery();
      expect(createChatCalls()).toMatchObject([
        { input: { settings: { profileId: "work" } } },
      ]);
      full.resolve(codexOnlyAccounts(false, false));
    },
  );

  it.each([
    ["a named default waiting for its folder", true, "work"],
    ["a local default", true, null],
    ["an explicit profile", false, "work"],
  ] as const)(
    "sends only the applicable install hint at handoff on 10.24 for %s",
    async (_label, accountFollowsDefault, profileId) => {
      vi.useFakeTimers();
      try {
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "epic.createChat": { major: 1, minor: 2 },
          "providers.list": { major: 10, minor: 24 },
        });
        const fullList = deferred<ProvidersListResponse>();
        const scoped: RequestOfMethod<HostRpcRegistry, "providers.list">[] = [];
        await mountWithCodexCatalog(
          "handoff",
          {
            ...(accountFollowsDefault
              ? { accountFollowsDefault: true as const }
              : {}),
            settings: { ...PICKED_SETTINGS, profileId },
          },
          () => ({
            harnesses: [
              ...CODEX_READY.harnesses,
              harnessRow("traycer", { enabled: true, available: true }),
            ],
          }),
          (params) => {
            if ("onlyProvider" in params && params.onlyProvider === "codex") {
              scoped.push(params);
              return codexOnlyAccounts(false, true);
            }
            return fullList.promise;
          },
        );
        await advanceReadinessClock(100);
        if (accountFollowsDefault) {
          expect(createChatCalls()).toEqual([]);
          await advanceReadinessClock(2_000);
          expect(scoped.length).toBeGreaterThan(1);
          const filtered = {
            native: null,
            onlyProvider: "codex",
            expectedEnvironmentId: PERSONAL_ENVIRONMENT_ID,
          };
          expect(scoped[0]).toEqual(
            profileId === null
              ? filtered
              : { ...filtered, waitingProfileId: profileId },
          );
          for (const poll of scoped.slice(1)) expect(poll).toEqual(filtered);
        } else {
          expect(scoped).toEqual([]);
        }
        fullList.resolve(codexOnlyAccounts(false, false));
        await advanceReadinessClock(100);
        const settings = { ...PICKED_SETTINGS, profileId: "work" };
        expect(createChatCalls()).toMatchObject([
          { input: { settings, initialMessage: { settings } } },
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ["auth", true, false],
    ["folder", false, true],
  ] as const)(
    "does not choose the work profile while its %s evidence is pending",
    async (_label, authPending, folderPending) => {
      vi.useFakeTimers();
      try {
        recordNegotiatedHostManifest(SANDBOX_HOST, {
          "epic.createChat": { major: 1, minor: 2 },
          "providers.list": { major: 10, minor: 23 },
        });
        const fullList = deferred<ProvidersListResponse>();
        const messenger = await mountWithCodexCatalog(
          "handoff",
          FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE,
          () => ({
            harnesses: [
              ...CODEX_READY.harnesses,
              harnessRow("traycer", { enabled: true, available: true }),
            ],
          }),
          (params) =>
            "onlyProvider" in params && params.onlyProvider === "codex"
              ? codexOnlyAccounts(authPending, folderPending)
              : fullList.promise,
        );
        await advanceReadinessClock(100);

        expect(messenger.calls).toContainEqual(
          expect.objectContaining({
            method: "providers.list",
            params: {
              native: null,
              onlyProvider: "codex",
              expectedEnvironmentId: PERSONAL_ENVIRONMENT_ID,
            },
          }),
        );
        expect(createChatCalls()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("uses the full provider list on a 10.22 host", async () => {
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
      "providers.list": { major: 10, minor: 22 },
    });
    const fullList = deferred<ProvidersListResponse>();
    const messenger = await mountWithCodexCatalog(
      "handoff",
      FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE,
      () => ({
        harnesses: [
          ...CODEX_READY.harnesses,
          harnessRow("traycer", { enabled: true, available: true }),
        ],
      }),
      () => fullList.promise,
    );
    await waitFor(() =>
      expect(messenger.calls).toContainEqual(
        expect.objectContaining({
          method: "providers.list",
          params: { native: null },
        }),
      ),
    );
    expect(createChatCalls()).toEqual([]);
    fullList.resolve(codexOnlyAccounts(false, false));
    await waitForAccountDelivery();

    expect(messenger.calls).toContainEqual(
      expect.objectContaining({
        method: "providers.list",
        params: { native: null },
      }),
    );
    expect(
      messenger.calls.some(
        (call) =>
          call.method === "providers.list" &&
          typeof call.params === "object" &&
          call.params !== null &&
          "onlyProvider" in call.params,
      ),
    ).toBe(false);
    expect(createChatCalls()).toMatchObject([
      {
        input: {
          settings: { ...PICKED_SETTINGS, profileId: "work" },
        },
      },
    ]);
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
      guestConfigured: true,
      phase: "ready",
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

    expectPlacedTerminal(SEND_ID, "user");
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
    expect(screen.getByTestId("sandbox-setup-step-applying")).toBeDefined();
    expect(
      screen.getByTestId("sandbox-setup-step-delivering").textContent,
    ).toContain("Delivering your message");
  });

  it("names the delivering step Opening your terminal for a pending terminal send", () => {
    seed({ ...SEEDED, send: { request: { kind: "terminal" }, text: "" } });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

    const step = screen.getByTestId("sandbox-setup-step-delivering");
    expect(step.textContent).toContain("Opening your terminal");
    expect(step.textContent).not.toContain("Delivering your message");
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
      phase: "ready",
    });
    answerSandboxRows([ready], Date.now() + 60_000);
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));
    mount();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expectPlacedTerminal(SEND_ID, "automatic");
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
          "drafts.findFiles",
          "epic.createChat",
        ]);
      }
    },
  );
});

describe("who pays for a pending sandbox Retry", () => {
  const name = persistKey(STORE_KEYS.stagedSandboxSend);
  const key = recordMapStorageKey(name, SURFACE);
  const personal = { type: "PERSONAL" } as const;
  const lost = { kind: "network-error", detail: "offline" } as const;
  function start(created: boolean) {
    seed({ ...SEEDED, phase: "creating", created });
    mocks.createSandbox.mockResolvedValue(lost);
    const stage = readStagedSandbox(SURFACE);
    if (!stage?.clientRequestId) throw new Error("missing create");
    return stage;
  }
  async function sent(count: number) {
    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(count);
      expect(stagedRunActive(SURFACE)).toBe(false);
    });
    return mocks.createSandbox.mock.calls[count - 1][0];
  }
  it.each(["503", "402", "failed", "lost"])(
    "retries a pending create after %s for the payer the line shows",
    async (kind) => {
      const failed = kind === "failed";
      const first = start(failed);
      if (failed) {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure: {
            kind: "failed",
            code: "PROVIDER_CREATE_FAILED",
            step: "booting",
          },
        });
        // Once the list confirms the failure the send returns to Drafts.
        answerSandboxRows([], 0);
      } else if (kind === "503")
        mocks.createSandbox.mockResolvedValueOnce(
          refusal(503, "provider_unavailable"),
        );
      else if (kind === "402")
        mocks.createSandbox.mockResolvedValueOnce({
          ...refusal(402, "insufficient_credit"),
          reason: "unverified",
        });
      mount();
      if (!failed) await sent(1);
      const retry = await screen.findByRole("button", {
        name: failed ? "Retry creation" : "Retry",
      });
      const payer = () =>
        screen.queryByTestId("sandbox-retry-payer")?.textContent;
      if (kind !== "lost") expect(payer()).toBe("Retry uses your credits.");
      act(() => chooseAcme());
      expect(payer()).toBe(
        kind === "lost" ? undefined : "Retry uses Acme's credits.",
      );
      fireEvent.click(retry);
      const next = await sent(failed ? 1 : 2);
      if (kind === "lost") {
        expect(next.clientRequestId).toBe(first.clientRequestId);
        expect(next.accountContext).toEqual(personal);
      } else {
        expect(next.clientRequestId).not.toBe(first.clientRequestId);
        expect(next.accountContext).toEqual(ACME_ACCOUNT);
      }
    },
  );

  it.each(["keyed", "unkeyed", "legacy", "created"])(
    "reloads a %s create with a missing or unreadable payer",
    async (kind) => {
      const stage = start(kind === "created");
      const { createAccount: _account, ...rest } = stage;
      const bad = { type: "TEAM" };
      const failure = { kind: "settings", code: "settings-not-applied" };
      const keyed =
        kind === "legacy"
          ? rest
          : {
              ...rest,
              createAccount: bad,
              ...(kind === "created" ? { failure } : {}),
            };
      const record =
        kind === "unkeyed"
          ? {
              ...rest,
              clientRequestId: null,
              target: { ...stage.target, account: bad },
            }
          : keyed;
      localStorage.setItem(key, JSON.stringify(record));
      chooseAcme();
      await reloadPendingSandboxStores();
      const restored = readStagedSandbox(SURFACE);
      if (kind === "created") {
        expect(restored).toMatchObject({
          clientRequestId: stage.clientRequestId,
          step: stage.step,
          failure,
          createdSandboxId: SANDBOX_ID,
        });
        expect(restored).not.toHaveProperty("createAccount");
        return;
      }
      mount();
      if (kind === "legacy") {
        const request = await sent(1);
        expect(request.clientRequestId).toBe(stage.clientRequestId);
        expect(request.accountContext).toBeUndefined();
        return;
      }
      const retry = await screen.findByRole("button", {
        name: "Retry creation",
      });
      expect(document.body.textContent).toContain("Couldn't start");
      expect(screen.getByTestId("sandbox-retry-payer").textContent).toBe(
        "Retry uses Acme's credits.",
      );
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem(key) ?? "null")).toMatchObject({
        clientRequestId: restored?.clientRequestId,
      });
      fireEvent.click(retry);
      const next = await sent(1);
      expect(next.clientRequestId).not.toBe(stage.clientRequestId);
      expect(next.accountContext).toEqual(ACME_ACCOUNT);
      expect(JSON.parse(localStorage.getItem(key) ?? "null")).toMatchObject({
        clientRequestId: next.clientRequestId,
        createAccount: ACME_ACCOUNT,
      });
    },
  );

  it.each([true, false])(
    "a web owner takes a Retry only for a readable pressed account: %s",
    async (readable) => {
      start(false);
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "unavailable", freshCreateKey: true },
      });
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const release = locks.holdGrants();
      onTestFinished(release);
      chooseAcme();
      mount();
      expect(
        (await screen.findByTestId("sandbox-retry-payer")).textContent,
      ).toBe("Retry uses Acme's credits.");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      const mailbox = recordMapStorageKey(name, "retry-request:" + SURFACE);
      const raw = localStorage.getItem(mailbox);
      if (!raw) throw new Error("no Retry saved");
      if (!readable)
        localStorage.setItem(
          mailbox,
          JSON.stringify({
            ...JSON.parse(raw),
            pressedAccount: { type: "TEAM" },
          }),
        );
      await act(() =>
        useAccountContextStore.setState({ accountContext: personal }),
      );
      const owner = holdPendingSandboxSendOwnership(SEND_ID);
      try {
        await act(async () => {
          release();
          expect(await owner.ready).toBe(true);
        });
        if (readable)
          expect((await sent(1)).accountContext).toEqual(ACME_ACCOUNT);
        else expect(mocks.createSandbox).not.toHaveBeenCalled();
      } finally {
        owner.release();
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
          phase: "ready",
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

  it("names the same create key again when the create was never answered", async () => {
    seed({ ...SEEDED, phase: "creating", created: false });
    const clientRequestId = readStagedSandbox(SURFACE)?.clientRequestId;
    if (clientRequestId === null || clientRequestId === undefined) {
      throw new Error("expected the create's key");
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
          phase: "ready",
        }),
      ]),
    );
    answerHost(SANDBOX_HOST, CODEX_READY);

    await reload();
    mount();

    await waitFor(() => {
      expect(createChatCalls()).toHaveLength(1);
    });
    expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    expect(mocks.createSandbox.mock.calls[0][0].clientRequestId).toBe(
      clientRequestId,
    );
  });

  it("retries an uncertain chat create from its saved request after the stage is missing", async () => {
    seed(SEEDED);
    mocks.createChatError = new Error("The reply was lost.");
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Couldn't confirm the bot was created.");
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
      "Couldn't confirm the bot was created.",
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
          content: sendable(MESSAGE_CONTENT),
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
    const first = createRecordMapStorage("sends", () => true);
    const second = createRecordMapStorage("sends", () => true);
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
    const newStorage = createRecordMapStorage("sends", () => true);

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
    const first = createRecordMapStorage("bySurface", () => true);
    const second = createRecordMapStorage("bySurface", () => true);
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
    const newStorage = createRecordMapStorage("bySurface", () => true);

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

describe("the delivery timing line of a held message", () => {
  // The line's state is kept by send id for the whole file, so each case has
  // its own.
  const readingMs = 3_600_000;
  const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 11]);

  beforeEach(() => {
    installFreshIndexedDb();
  });

  afterEach(() => {
    resetDraftBlobTransportForTests();
  });

  function seedTimed(sendId: string): void {
    seed({ ...SEEDED, send: { id: sendId } });
    answerHost(SANDBOX_HOST, CODEX_READY);
  }

  /** The line's Retry, pressed an hour after it came up. */
  async function retryLater(
    spend: (ms: number) => void,
    lines: () => unknown[],
  ): Promise<void> {
    spend(readingMs);
    fireEvent.click(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    );
    await untilLanded(() => lines().length === 2);
    expect(lines()[1]).toMatchObject({ outcome: "delivered" });
    expect(
      z.object({ totalMs: z.number() }).parse(lines()[1]).totalMs,
    ).toBeLessThan(readingMs);
  }

  it("logs one delivered line with each step in order and no account, host or message text", async () => {
    const { lines } = deliveryLines();
    readListAnsweringAfter(50);
    seedTimed("send-timing-delivered");
    mount();

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    expectDeliveredLine(lines()[0], "send-timing-delivered");
    expect(lines()[0]).toMatchObject({
      agentRelease: "executable",
      hintAttempts: 0,
    });
    expect(lines()[0]).not.toHaveProperty("accountWaitStartMs");
  });

  it("logs a refused create once, and the Retry that delivers on its own line", async () => {
    const { lines, spend } = deliveryLines();
    mocks.createChatRefusal = {
      kind: "local-store-unavailable",
      message: "The local store is busy.",
      remedy: "Try again after the other window closes.",
    };
    seedTimed("send-timing-refused");
    mount();

    await screen.findByTestId("sandbox-refusal-line");
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-refused",
        outcome: "refused",
      }),
    ]);

    // The person leaves the refusal up for an hour before pressing.
    spend(readingMs);
    mocks.createChatRefusal = null;
    fireEvent.click(screen.getByTestId("sandbox-refusal-send-again"));

    await waitFor(() => {
      expect(lines()).toHaveLength(2);
    });
    const retried = z.object({ totalMs: z.number() }).parse(lines()[1]);
    expect(lines()[1]).toMatchObject({ outcome: "delivered" });
    expect(retried.totalMs).toBeLessThan(readingMs);
  });

  it("ends the line when an image cannot be prepared, so a later Retry is timed on its own", async () => {
    const { lines, spend } = deliveryLines();
    const hash = await landingImageStore.sha256Hex(imageBytes);
    seed({
      ...SEEDED,
      send: {
        id: "send-timing-upload",
        content: {
          type: "doc",
          content: [
            {
              type: "imageAttachment",
              attrs: { hash, byHashEligible: true, mimeType: "image/png" },
            },
          ],
        },
      },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilLanded(() => lines().length === 1);
    expect(lines()[0]).toMatchObject({
      pendingId: "send-timing-upload",
      outcome: "not-sent",
    });
    expect(lines()[0]).toHaveProperty("prepareMs");
    expect(lines()[0]).not.toHaveProperty("contentMs");

    await putAndEnd(landingImageStore.startImageWrite(), imageBytes);
    await retryLater(spend, lines);
  });

  it("ends the line when the claim cannot be saved, so a later Retry is timed on its own", async () => {
    const { lines, spend } = deliveryLines();
    const real = usePendingSandboxSendStore.getState().beginDispatch;
    usePendingSandboxSendStore.setState({
      beginDispatch: vi.fn(real).mockReturnValueOnce(false),
    });
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ beginDispatch: real });
    });
    seedTimed("send-timing-claim");
    mount();

    await untilLanded(() => lines().length === 1);
    expect(lines()[0]).toMatchObject({
      pendingId: "send-timing-claim",
      outcome: "not-sent",
    });
    expect(lines()[0]).toHaveProperty("contentMs");
    expect(lines()[0]).not.toHaveProperty("claimedMs");

    await retryLater(spend, lines);
  });

  it.each([
    {
      outcome: "refused",
      error: new HostRpcError({
        code: "FORBIDDEN",
        message: "the host's sentence",
        requestId: "request-1",
        method: "epic.createChat",
        fatalDetails: null,
      }),
    },
    { outcome: "failed", error: new Error("The reply was lost.") },
  ])(
    "calls a create that threw $outcome, by whether the host definitely refused it",
    async ({ outcome, error }) => {
      const { lines } = deliveryLines();
      mocks.createChatError = error;
      seedTimed(`send-timing-thrown-${outcome}`);
      mount();

      await untilLanded(() => lines().length > 0);
      await settleAsyncWork();
      expect(lines()).toEqual([
        expect.objectContaining({
          pendingId: `send-timing-thrown-${outcome}`,
          outcome,
        }),
      ]);
    },
  );

  it("logs a settings failure that lands before the claim as settings", async () => {
    const { lines } = deliveryLines();
    mocks.settingsReady = false;
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    seedTimed("send-timing-settings");
    mount();

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    await settleAsyncWork();
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-settings",
        outcome: "settings",
      }),
    ]);
    expect(lines()[0]).not.toHaveProperty("claimedMs");
  });

  it("logs an agent that cannot run there as no-provider", async () => {
    const { lines } = deliveryLines();
    seed({ ...SEEDED, send: { id: "send-timing-no-provider" } });
    answerHost(SANDBOX_HOST, CODEX_MISSING_FROM_HOST);
    mount();

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    await settleAsyncWork();
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-no-provider",
        outcome: "no-provider",
      }),
    ]);
    expect(lines()[0]).not.toHaveProperty("claimedMs");
  });

  it("ends the line at a sign-out, and times the delivery after the next sign-in on its own", async () => {
    const restoreLocks = await installLocksAndHydrateComposer();
    onTestFinished(restoreLocks);
    const { spend, lines } = deliveryLines();
    seed({ ...SEEDED, send: { id: "send-timing-signout" } });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    await settleAsyncWork();
    expect(lines()).toEqual([]);

    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    await settleAsyncWork();
    spend(readingMs);
    act(() => userSignedIn());
    // Signing out drops the record that this list was read.
    answerSandboxRows(mocks.sandboxes, Date.now() + 120_000);
    answerHost(SANDBOX_HOST, CODEX_READY);

    await untilLanded(() =>
      lines().some(
        (line) =>
          z.object({ outcome: z.string() }).parse(line).outcome === "delivered",
      ),
    );
    await settleAsyncWork();
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-signout",
        outcome: "interrupted",
      }),
      expect.objectContaining({
        pendingId: "send-timing-signout",
        outcome: "delivered",
      }),
    ]);
    expect(
      z.object({ totalMs: z.number() }).parse(lines()[1]).totalMs,
    ).toBeLessThan(readingMs);
  });

  it("logs one withdrawn line for a message given back while it waits for its agent", async () => {
    const restoreLocks = await installLocksAndHydrateComposer();
    onTestFinished(restoreLocks);
    const { lines } = deliveryLines();
    seed({ ...SEEDED, send: { id: "send-timing-withdrawn" } });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    await settleAsyncWork();
    expect(lines()).toEqual([]);

    const gone = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "destroying",
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([gone]));
    answerSandboxRows([gone], Date.now() + 120_000);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-withdrawn",
        outcome: "withdrawn",
      }),
    ]);
  });

  it("logs one withdrawn line for a message the person stops while it waits for its agent", async () => {
    const restoreLocks = await installLocksAndHydrateComposer();
    onTestFinished(restoreLocks);
    const { lines } = deliveryLines();
    seed({ ...SEEDED, send: { id: "send-timing-stopped" } });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    await settleAsyncWork();
    expect(lines()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-timing-stopped",
        outcome: "withdrawn",
      }),
    ]);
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
        message: null,
      });
      mount();

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
          kind: "credits",
        });
      });
      expect(createChatCalls()).toEqual([]);

      // The New bot box is already open, and empty.
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
        box: "already-open",
      });
      fireEvent.click(
        within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
          name: "Use Task host",
        }),
      );

      await act(async () => {
        await resumePendingSandboxMessageReturn(SEND_ID);
      });
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        { epicId: "epic-1", tabId: "tab-1", placement: PANE },
      );
      // An open box reads its draft only as it mounts: a new `box` mounts it.
      const box = useNewConversationModalOpenStore.getState().request?.box;
      expect(box).toEqual(expect.any(String));
      expect(box).not.toBe("already-open");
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
        guestConfigured: true,
        phase: "ready",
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

      // The row must be seen before it disappears. A ready row can already
      // deliver the message before the next listing.
      const row = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "creating",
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
  const SAVED_LINE = "Your message wasn't sent. It's saved in your drafts.";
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
    mountDriverOn(client);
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
        failure: { kind: "timed-out", step: "creating" },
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

  function rowIn(
    state: "suspended" | "stopped" | "awake" | "resuming",
  ): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      guestConfigured: state === "awake" ? true : null,
      phase: state === "awake" ? "ready" : null,
      environmentId: PERSONAL_ENVIRONMENT_ID,
    });
  }

  it("keeps a rehydrated message visible while its sandbox waits for capacity", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      phase: "creating",
      created: true,
      elapsedSeconds: 240,
    });
    const queued = {
      ...rowIn("resuming"),
      capacityWait: {
        operationId: "550e8400-e29b-41d4-a716-446655440000",
        since: Date.now() - 240_000,
      },
      wakeOperationId: "550e8400-e29b-41d4-a716-446655440000",
      capacityWaitSupported: true as const,
    } satisfies SandboxSummary;
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [queued];
    mocks.listSandboxes.mockResolvedValue(listAnswers([queued]));
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBe(
        queued.wakeOperationId,
      );
    });
    const setupLine = screen.getByTestId("sandbox-setup-line");
    expect(setupLine.textContent).toContain("Waiting for room");
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );
    expect(
      screen.getByRole("button", { name: "Cancel the message" }),
    ).toBeDefined();
    expect(mocks.wake).not.toHaveBeenCalled();

    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]?.text).toBe(
      "fix the login bug",
    );
    expect(createChatCalls()).toEqual([]);
  });

  it("offers Don’t open terminal for a signed-in client that cannot cancel the wait", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: { kind: "terminal" }, text: "" },
      phase: "creating",
      created: true,
      elapsedSeconds: 240,
    });
    const queued = {
      ...rowIn("resuming"),
      capacityWait: {
        operationId: "550e8400-e29b-41d4-a716-446655440000",
        since: Date.now() - 240_000,
      },
      wakeOperationId: "550e8400-e29b-41d4-a716-446655440000",
      capacityWaitSupported: true as const,
    } satisfies SandboxSummary;
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [queued];
    mocks.listSandboxes.mockResolvedValue(listAnswers([queued]));
    const listed = Promise.withResolvers<void>();
    const unsubscribe = useStagedSandboxStore.subscribe(() => {
      if (
        readStagedSandbox(SURFACE)?.wakeOperationId === queued.wakeOperationId
      )
        listed.resolve();
    });
    onTestFinished(unsubscribe);
    const { client } = mountDroppableStrip();
    // Ownership mounts the driver whose effect reports the wake ID.
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    try {
      await act(async () => {
        expect(await ownership.ready).toBe(true);
      });
    } finally {
      ownership.release();
    }
    await act(async () => listed.promise);
    const binding = renderHook(() => useHostBinding()).result.current;
    if (binding === null) throw new Error("Expected a host binding");
    expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
      "Waiting for room",
    );
    const withdraw = screen.getByRole("button", {
      name: "Don’t open terminal",
    });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();

    fireEvent.click(withdraw);

    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID],
    ).toBeUndefined();
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(
      client.getQueryData(sandboxQueryKeys.list(binding.auth, "user-1")),
    ).toMatchObject({
      sandboxes: [
        {
          id: queued.id,
          capacityWait: { operationId: queued.wakeOperationId },
        },
      ],
    });
    expect(mocks.cancelSandboxWake).not.toHaveBeenCalled();
  });

  describe("where the wait can be cancelled", () => {
    const OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";

    async function mountQueued(
      send: (typeof SEND_BY_KIND)[keyof typeof SEND_BY_KIND] | null,
    ): Promise<{
      readonly client: QueryClient;
      readonly dropStrip: () => void;
    }> {
      mocks.capacityWaitSupported = true;
      userSignedIn();
      onTestFinished(installImmediateExclusiveLocks());
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        ...(send === null ? {} : { send }),
        phase: "creating",
        created: true,
        elapsedSeconds: 240,
      });
      const queued = {
        ...rowIn("resuming"),
        capacityWait: {
          operationId: OPERATION_ID,
          since: Date.now() - 240_000,
        },
        wakeOperationId: OPERATION_ID,
        capacityWaitSupported: true as const,
      } satisfies SandboxSummary;
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [queued];
      mocks.listSandboxes.mockResolvedValue(listAnswers([queued]));
      const view = mountDroppableStrip();
      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBe(OPERATION_ID);
      });
      return view;
    }

    it("draws one Cancel for a pending terminal send, and its press cancels the wait and ends the send", async () => {
      await mountQueued({ request: { kind: "terminal" }, text: "" });

      expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
      expect(
        screen.queryByRole("button", { name: "Cancel the message" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBe(
          undefined,
        );
      });
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
        "sbx-1",
        OPERATION_ID,
      );
    });

    it.each([
      ["409", "sandbox_transition_conflict"],
      ["404", "sandbox_not_found"],
    ])(
      "keeps a pending terminal send when the cancel answers a %s refusal",
      async (status, code) => {
        const answer = Promise.withResolvers<SandboxCancelWakeFetchResult>();
        mocks.cancelSandboxWake.mockReturnValueOnce(answer.promise);
        await mountQueued({ request: { kind: "terminal" }, text: "" });

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => {
          expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
        });
        await act(async () => {
          answer.resolve(refusal(Number(status), code));
          await answer.promise;
        });
        // The press is idle again once its mutation has answered.
        await waitFor(() => {
          expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
            "disabled",
            false,
          );
        });

        expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toBeDefined();
      },
    );

    /** The terminal send's Cancel is pressed and its answer is held. */
    async function pressHeldCancel(): Promise<{
      readonly held: PromiseWithResolvers<SandboxCancelWakeFetchResult>;
      readonly client: QueryClient;
      readonly dropStrip: () => void;
    }> {
      const held = Promise.withResolvers<SandboxCancelWakeFetchResult>();
      mocks.cancelSandboxWake.mockReturnValueOnce(held.promise);
      const { client, dropStrip } = await mountQueued({
        request: { kind: "terminal" },
        text: "",
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      });
      return { held, client, dropStrip };
    }

    async function answerOk(
      held: PromiseWithResolvers<SandboxCancelWakeFetchResult>,
      client: QueryClient,
    ): Promise<void> {
      const mutationKey = sandboxMutationKeys.cancelWake(
        "user-1",
        SANDBOX_ID,
        OPERATION_ID,
      );
      expect(client.isMutating({ mutationKey })).toBe(1);
      const idle = Promise.withResolvers<void>();
      const unsubscribe = client.getMutationCache().subscribe(() => {
        if (client.isMutating({ mutationKey }) === 0) idle.resolve();
      });
      try {
        await act(async () => {
          held.resolve({ kind: "ok" });
          await idle.promise;
        });
      } finally {
        unsubscribe();
      }
    }

    it("leaves the send alone when its stage holds a newer start by the time the cancel answers", async () => {
      const { held, client } = await pressHeldCancel();
      const older = readStagedSandbox(SURFACE)?.clientRequestId;
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, RESUME_TARGET);
      });
      expect(readStagedSandbox(SURFACE)?.clientRequestId).not.toBe(older);

      await answerOk(held, client);

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    });

    it.each([
      ["before Retry populates wakeOperationId", false],
      ["after Retry populates a new wakeOperationId", false],
      ["before Retry populates wakeOperationId", true],
      ["after Retry populates a new wakeOperationId", true],
    ] as const)(
      "keeps a pending terminal send on Retry with the same clientRequestId (%s, press after Retry: %s) when the first wake's cancel settles late",
      async (timing, cancelAfterRetry) => {
        const OPERATION_ID_B = "660e8400-e29b-41d4-a716-446655440001";
        mocks.capacityWaitSupported = true;
        userSignedIn();
        onTestFinished(installImmediateExclusiveLocks());

        const wakeA = Promise.withResolvers<
          | import("@traycer-clients/shared/host-client/sandbox-control").SandboxWakeOutcome
          | null
        >();
        const wakeB = Promise.withResolvers<
          | import("@traycer-clients/shared/host-client/sandbox-control").SandboxWakeOutcome
          | null
        >();
        onTestFinished(() => {
          wakeA.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
          wakeB.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
        });
        mocks.wake.mockReset();
        mocks.wake
          .mockReturnValueOnce(wakeA.promise)
          .mockReturnValueOnce(wakeB.promise);

        // A terminal request handed over now starts its own wake run.
        const sourceSurface = "retry-after-late-cancel";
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
        const queuedA = {
          ...rowIn("resuming"),
          capacityWait: {
            operationId: OPERATION_ID,
            since: Date.now() - 240_000,
          },
          wakeOperationId: OPERATION_ID,
          capacityWaitSupported: true as const,
        } satisfies SandboxSummary;
        const resting = {
          ...rowIn("suspended"),
          capacityWaitSupported: true as const,
        } satisfies SandboxSummary;
        answerSandboxRows([resting], FRESH);
        mocks.listSandboxes.mockResolvedValue(listAnswers([resting]));

        const binding = renderHook(() => useHostBinding()).result.current;
        if (binding === null) throw new Error("Expected a host binding");
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: Infinity } },
        });
        client.setQueryData(sandboxQueryKeys.list(binding.auth, "user-1"), {
          sandboxes: [resting],
        });
        render(
          <RunnerHostContext.Provider value={RUNNER_HOST}>
            <QueryClientProvider client={client}>
              <PendingSandboxSendsDriver />
              <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />
            </QueryClientProvider>
          </RunnerHostContext.Provider>,
        );
        await waitFor(() => {
          expect(mocks.wake).toHaveBeenCalledTimes(1);
        });
        act(() => {
          answerSandboxRows([queuedA], FRESH + 1);
          client.setQueryData(sandboxQueryKeys.list(binding.auth, "user-1"), {
            sandboxes: [queuedA],
          });
        });
        act(() => {
          useStagedSandboxStore
            .getState()
            .report(surfaceKey, { wakeOperationId: OPERATION_ID });
        });
        const createKey = readStagedSandbox(surfaceKey)?.clientRequestId;
        expect(createKey).not.toBeNull();

        const heldCancel =
          Promise.withResolvers<SandboxCancelWakeFetchResult>();
        mocks.cancelSandboxWake.mockReturnValueOnce(heldCancel.promise);
        const heldRefresh = Promise.withResolvers<void>();
        vi.spyOn(client, "invalidateQueries").mockImplementationOnce(
          () => heldRefresh.promise,
        );

        async function pressCancelForA() {
          fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
          await waitFor(() => {
            expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
          });
          expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
            SANDBOX_ID,
            OPERATION_ID,
          );
        }
        if (!cancelAfterRetry) await pressCancelForA();

        act(() => {
          answerSandboxRows([resting], Date.now() + 1_000);
        });
        await act(async () => {
          wakeA.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
          await wakeA.promise;
        });

        const retry = await screen.findByRole("button", { name: "Retry" });
        fireEvent.click(retry);
        await waitFor(() => {
          expect(mocks.wake).toHaveBeenCalledTimes(2);
        });
        expect(readStagedSandbox(surfaceKey)).toMatchObject({
          phase: "creating",
          clientRequestId: createKey,
          wakeOperationId: null,
        });

        if (cancelAfterRetry) {
          act(() => answerSandboxRows([queuedA], Date.now() + 1_001));
          expect(readStagedSandbox(surfaceKey)?.wakeOperationId).toBeNull();
          await pressCancelForA();
        }

        if (timing === "after Retry populates a new wakeOperationId") {
          const queuedB = {
            ...rowIn("resuming"),
            capacityWait: {
              operationId: OPERATION_ID_B,
              since: Date.now() - 10_000,
            },
            wakeOperationId: OPERATION_ID_B,
            capacityWaitSupported: true as const,
          } satisfies SandboxSummary;
          act(() => {
            answerSandboxRows([queuedB], Date.now() + 2_000);
            client.setQueryData(sandboxQueryKeys.list(binding.auth, "user-1"), {
              sandboxes: [queuedB],
            });
          });
          act(() => {
            useStagedSandboxStore
              .getState()
              .report(surfaceKey, { wakeOperationId: OPERATION_ID_B });
          });
          expect(readStagedSandbox(surfaceKey)?.wakeOperationId).toBe(
            OPERATION_ID_B,
          );
        } else {
          expect(readStagedSandbox(surfaceKey)?.wakeOperationId).toBeNull();
        }

        await act(async () => {
          heldCancel.resolve({ kind: "ok" });
          await heldCancel.promise;
        });
        await act(async () => {
          heldRefresh.resolve();
          await heldRefresh.promise;
        });
        await waitFor(() => {
          expect(
            client.isMutating({
              mutationKey: sandboxMutationKeys.cancelWake(
                "user-1",
                SANDBOX_ID,
                OPERATION_ID,
              ),
            }),
          ).toBe(0);
        });
        await act(async () => {});

        expect(
          usePendingSandboxSendStore.getState().sends[sendId],
        ).toBeDefined();
        expect(readStagedSandbox(surfaceKey)).toMatchObject({
          phase: "creating",
          clientRequestId: createKey,
        });
      },
    );

    it("still ends the send when the wait line is gone before the cancel answers", async () => {
      const { held, client } = await pressHeldCancel();
      act(() => {
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { failure: { kind: "rested" } });
      });

      await answerOk(held, client);

      expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBe(
        undefined,
      );
    });

    it("ends nothing when the strip is gone before the cancel answers", async () => {
      const { held, client, dropStrip } = await pressHeldCancel();
      act(() => {
        dropStrip();
      });
      expect(screen.queryByTestId("pending-sandbox-send")).toBeNull();

      await answerOk(held, client);

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    });

    it("keeps a pending message send's Cancel the message beside the wait's Cancel, and only the wait's sends the cancel", async () => {
      await mountQueued(null);

      expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      });
      expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
        "sbx-1",
        OPERATION_ID,
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();

      fireEvent.click(
        screen.getByRole("button", { name: "Cancel the message" }),
      );
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBe(
          undefined,
        );
      });
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
    });
  });

  it("holds a reloaded message on 'Wake cancelled' when its own saved wait was cancelled while the app was away, never sending it", async () => {
    mocks.capacityWaitSupported = true;
    onTestFinished(installImmediateExclusiveLocks());
    const OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      phase: "creating",
      created: true,
    });
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { wakeOperationId: OPERATION_ID });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "creating",
      step: "booting",
      wakeOperationId: OPERATION_ID,
      failure: null,
    });
    const cancelled = {
      ...rowIn("stopped"),
      failureCode: "capacity-wait-cancelled",
      wakeOperationId: OPERATION_ID,
      capacityWaitSupported: true as const,
    } satisfies SandboxSummary;
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [cancelled];
    mocks.listSandboxes.mockResolvedValue(listAnswers([cancelled]));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
        kind: "failed",
        code: "wake",
        failureCode: "capacity-wait-cancelled",
      }),
    );
    expect(
      within(await screen.findByTestId("sandbox-setup-line-toggle")).getByText(
        "Wake cancelled",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("sandbox-setup-retry")).toBeTruthy();
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      "fix the login bug",
    );
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]?.text).toBe(
      "fix the login bug",
    );
    await settleAsyncWork();
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)?.phase).not.toBe("handoff");
  });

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
    expect(line.textContent).toContain("build-box is suspended");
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
    answerSandboxRows([rowIn("awake")], FRESH);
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

/** The title of the report a toast's Report issue action opens, or null when it offers none. */
function reportTitleOfToast(options: ExternalToast | undefined): string | null {
  useDesktopDialogStore.setState({ reportIssueContext: null });
  const cancel = options?.cancel;
  if (typeof cancel === "object" && cancel !== null && "onClick" in cancel) {
    const action = render(
      <button type="button" onClick={cancel.onClick}>
        Report
      </button>,
    );
    fireEvent.click(action.getByRole("button", { name: "Report" }));
    action.unmount();
  }
  return useDesktopDialogStore.getState().reportIssueContext?.title ?? null;
}

function savedReturnRetry(): () => void {
  const notice = vi
    .mocked(toast.error)
    .mock.calls.find(
      ([, options]) => options?.id === "phone-draft-save-failed",
    );
  const action = notice?.[1]?.action;
  if (
    !action ||
    typeof action !== "object" ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  )
    throw new Error("Missing draft save Retry");
  return () => {
    Reflect.apply(action.onClick, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
  };
}

describe("a message for an existing chat whose sandbox rests", () => {
  const FRESH = Date.now() + 60_000;
  const MESSAGE_REQUEST = { kind: "message", chatId: "existing-chat" } as const;

  function rowIn(state: "suspended" | "stopped" | "awake"): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      guestConfigured: state === "awake" ? true : null,
      phase: state === "awake" ? "ready" : null,
      environmentId: PERSONAL_ENVIRONMENT_ID,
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
      files: NO_FILES,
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

  it("does not ask about a held message's files before its computer is there", async () => {
    const file = await deviceFile("a.csv");
    const content = docOfDeviceFiles([file]);
    const target: RestingChatSandbox = {
      kind: "resting",
      sandbox: { ...rowIn("suspended"), guestConfigured: true },
      configuration: { kind: "personal" },
    };
    mocks.sandboxCatalogue = { providers: [] };
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const message: ChatComposerSubmitInput = {
      files: NO_FILES,
      content,
      contentText: "",
      attachments: [],
      settings: PICKED_SETTINGS,
      deliveryPolicy: "auto",
      restartConfirmed: false,
      restore: { content, browserAnnotations: [] },
    };
    const { result } = renderHook(() =>
      useBoundSandboxSend({
        epicId: "epic-1",
        chatId: "existing-chat",
        target,
      }),
    );
    expect(result.current(message)).toBe(true);

    mountInChat();
    await waitFor(() => expect(mocks.wake).toHaveBeenCalledTimes(1));
    await settleAsyncWork();

    expect(mocks.wire).not.toContain("drafts.findFiles");
  });

  it("holds an unclaimed message on 'Wake cancelled' when its capacity wait is cancelled, keeps it in the thread, and wakes again only on Retry", async () => {
    const target: RestingChatSandbox = {
      kind: "resting",
      sandbox: { ...rowIn("suspended"), guestConfigured: true },
      configuration: { kind: "personal" },
    };
    mocks.sandboxCatalogue = { providers: [] };
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.wake.mockResolvedValueOnce({
      kind: "stopped",
      detail: "capacity-wait-cancelled",
    });
    const message: ChatComposerSubmitInput = {
      files: NO_FILES,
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

    mountInChat();
    await waitFor(() => expect(mocks.wake).toHaveBeenCalledTimes(1));

    // The cancelled wait is a failed wake with its code, not a rest.
    await waitFor(() =>
      expect(
        Object.values(useStagedSandboxStore.getState().bySurface)[0]?.failure,
      ).toMatchObject({
        kind: "failed",
        code: "wake",
        failureCode: "capacity-wait-cancelled",
      }),
    );
    expect(
      within(await screen.findByTestId("sandbox-setup-line-toggle")).getByText(
        "Wake cancelled",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
      message.contentText,
    );
    expect(
      Object.values(usePendingSandboxSendStore.getState().sends),
    ).toMatchObject([
      { request: { kind: "message", chatId: "existing-chat" }, delivery: null },
    ]);
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("existing-chat"))
      ]?.content,
    ).not.toEqual(MESSAGE_CONTENT);
    expect(createChatCalls()).toEqual([]);
    // No automatic second wake while the hold stands.
    await settleAsyncWork();
    expect(mocks.wake).toHaveBeenCalledTimes(1);

    // The person's own Retry starts a fresh wake through the real wake, over a
    // recording lifecycle route, on a resting row that supports waiting.
    mocks.realWake = true;
    mocks.capacityWaitSupported = true;
    mocks.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [{ ...rowIn("suspended"), capacityWaitSupported: true }],
      },
    });
    mocks.runSandboxVerb.mockReturnValue(new Promise<never>(() => undefined));
    fireEvent.click(await screen.findByTestId("sandbox-setup-retry"));
    await waitFor(() => expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(1));
    // The explicit Retry opts in; the cancelled wake it replaces was a mock.
    expect(mocks.runSandboxVerb).toHaveBeenCalledWith(
      SANDBOX_ID,
      "resume",
      expect.objectContaining({ waitForCapacity: true }),
      expect.any(Number),
    );
    expect(mocks.wake).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["suspended", RESUME_TARGET],
    ["stopped", START_TARGET],
  ] as const)(
    "returns the message to the chat's composer when a %s sandbox rests past handoff: no wake, no dispatch, no new chat",
    async (state, target) => {
      const restoreLocks = await installLocksAndHydrateComposer();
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

  /** Hands an annotated message for the resting chat to its sandbox and returns the pending record. */
  function handOffAnnotatedBoundSend(sourceKind: "browser" | "canvas") {
    const originalHash = "a".repeat(64);
    const captureHash = "b".repeat(64);
    const imageAtom = (
      id: string,
      hash: string,
      b64content: string | null,
    ) => ({
      id,
      fileName: `${id}.png`,
      hash,
      mimeType: "image/png",
      size: 4,
      b64content,
    });
    const pageLocation = {
      tabId: "capture-tab",
      sessionId: "capture-session",
      origin: "https://example.test",
      pageUrl: "https://example.test/details",
      pageTitle: "Details",
    };
    const common = {
      kind: "browser-annotation" as const,
      annotationId: "page-capture",
      capturedAt: 1,
      comment: "Review this page",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: captureHash,
      droppedElementCount: 0,
    };
    // A canvas card lives in the window's session sidecar, a page card in the
    // chat's saved row.
    const page: BrowserAnnotationRecord =
      sourceKind === "browser"
        ? {
            ...common,
            ...pageLocation,
            source: { kind: "browser", ...pageLocation },
          }
        : {
            ...common,
            source: {
              kind: "canvas",
              artifactId: "board-1",
              artifactTitle: "Board",
              boardPath: "board.html",
              canvasPage: null,
            },
          };
    const rawContent = appendImageAttachmentAtoms(MESSAGE_CONTENT, [
      imageAtom("original-image", originalHash, null),
    ]);
    const submittedContent = appendImageAttachmentAtoms(MESSAGE_CONTENT, [
      imageAtom("original-image", originalHash, "AQIDBA=="),
      imageAtom("page-crop", captureHash, "BQYHCA=="),
    ]);
    const target: RestingChatSandbox = {
      kind: "resting",
      sandbox: { ...rowIn("suspended"), guestConfigured: true },
      configuration: { kind: "personal" },
    };
    const { result } = renderHook(() =>
      useBoundSandboxSend({
        epicId: "epic-1",
        chatId: "existing-chat",
        target,
      }),
    );
    expect(
      result.current({
        files: NO_FILES,
        content: submittedContent,
        contentText: "fix the login bug",
        attachments: [],
        settings: PICKED_SETTINGS,
        deliveryPolicy: "auto",
        restartConfirmed: false,
        restore: {
          content: rawContent,
          browserAnnotations: [page],
        },
      }),
    ).toBe(true);

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    const [handed] = sends;
    return {
      originalHash,
      captureHash,
      rawContent,
      submittedContent,
      page,
      handed,
    };
  }

  it("returns an annotated bound send's editor document and cards to its chat", async () => {
    const restoreLocks = await installLocksAndHydrateComposer();
    try {
      const {
        originalHash,
        captureHash,
        rawContent,
        submittedContent,
        page,
        handed,
      } = handOffAnnotatedBoundSend("browser");
      expect(handed.content).toEqual(submittedContent);
      expect(handed.restoreContent).toEqual(rawContent);

      await reloadPendingSandboxStores();
      expect(
        usePendingSandboxSendStore.getState().sends[handed.id]?.restoreContent,
      ).toEqual(rawContent);
      expect(landingLiveImageRootHashes().has(originalHash)).toBe(true);
      expect(landingLiveImageRootHashes().has(captureHash)).toBe(true);
      await returnPendingSandboxMessage(handed.id, false, false);
      const restored =
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("existing-chat"))
        ];
      expect(restored?.content).toEqual(rawContent);
      expect(restored?.browserAnnotations).toEqual([page]);
    } finally {
      restoreLocks();
    }
  });

  describe("a cancelled annotated bound send while the account's draft save is blocked", () => {
    const pendingRecordKey = (id: string): string =>
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id);

    function signInAsOtherAccount(): void {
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
    }

    // The owner's saved row for the chat, read from the storage a reload
    // reads, never from memory or from the pending record.
    function durableChatRow(owner: string): Record<string, unknown> | null {
      const stamped = stampDraftKey(
        owner,
        chatDraftKey(epic1Chat("existing-chat")),
      );
      const raw = localStorage.getItem(
        phoneDraftRowKey(
          persistKey(STORE_KEYS.composerDraftByTask),
          owner,
          "drafts",
          stamped,
        ),
      );
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      const state = isRecord(parsed) ? parsed.state : null;
      const drafts = isRecord(state) ? state.drafts : null;
      const row = isRecord(drafts) ? drafts[stamped] : null;
      return isRecord(row) ? row : null;
    }

    // Any key outside the pending record holding the card is a saved copy.
    function savedCopiesOf(annotationId: string): string[] {
      const pendingRecords = persistKey(STORE_KEYS.pendingSandboxSend);
      return Object.keys(localStorage).filter(
        (key) =>
          !key.startsWith(pendingRecords) &&
          (localStorage.getItem(key) ?? "").includes(annotationId),
      );
    }

    // The owner holds the send before the account grant is blocked, as the
    // app's own window does.
    async function ownBeforeBlocking(id: string): Promise<void> {
      const owner = holdPendingSandboxSendOwnership(id);
      onTestFinished(owner.release);
      expect(await owner.ready).toBe(true);
    }

    it.each(["held", "denied"] as const)(
      "keeps the pending message and its cards through sign-out and reload while the draft save is %s, and returns them only to the original owner",
      async (mode) => {
        const locks = installFakeWebLocks();
        onTestFinished(locks.restore);
        const { rawContent, page, handed } =
          handOffAnnotatedBoundSend("browser");
        await ownBeforeBlocking(handed.id);
        const unblock =
          mode === "held" ? locks.holdGrants() : locks.refuseRequests();
        onTestFinished(unblock);
        const key = pendingRecordKey(handed.id);

        const attempt = returnPendingSandboxMessage(handed.id, false, false);
        const draftId =
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ]?.draftId;
        if (!draftId) throw new Error("Missing returned chat draft");
        const saving = pendingPhoneDraftWrite(draftId);
        expect(saving).not.toBeNull();
        if (mode === "denied") expect(await saving).toBe(false);

        // Retiring the record or recording the return before the text and the
        // cards are durable would leave the sign-out below with no copy.
        const kept = localStorage.getItem(key);
        expect(kept).not.toBe("null");
        expect(kept).toContain("returnRequested");
        expect(kept).toContain(page.annotationId);
        expect(
          usePendingSandboxSendStore.getState().sends[handed.id]
            ?.returnRequested,
        ).toMatchObject({ saveInDrafts: false });
        expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual(
          {},
        );

        signInAsOtherAccount();
        unblock();
        expect(await saving).toBe(false);
        expect(await attempt).toEqual({ kind: "none" });
        await requireAccountStorageLock(() => undefined);
        expect(localStorage.getItem(key)).toBe(kept);
        expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual(
          {},
        );
        expect(savedCopiesOf(page.annotationId)).toEqual([]);
        expect(durableChatRow("user-1")).toBeNull();
        expect(durableChatRow("other")).toBeNull();

        await reloadPendingSandboxStores();
        expect(localStorage.getItem(key)).toBe(kept);
        act(() => userSignedIn());
        const resumed = await resumePendingSandboxMessageReturn(handed.id);

        expect(resumed).toMatchObject({
          kind: "chat",
          chatId: "existing-chat",
        });
        const restored =
          useComposerDraftStore.getState().drafts[
            chatDraftKey(epic1Chat("existing-chat"))
          ];
        expect(restored?.content).toEqual(rawContent);
        expect(restored?.browserAnnotations).toEqual([page]);
        expect(durableChatRow("user-1")).toMatchObject({
          content: rawContent,
          browserAnnotations: [{ annotationId: page.annotationId }],
        });
        expect(durableChatRow("other")).toBeNull();
        expect(localStorage.getItem(key)).toBe("null");
        expect(
          Object.keys(useStoppedSandboxSendReceiptStore.getState().receipts),
        ).toEqual([handed.id]);
      },
    );

    it("returns the message and its cards once when the same owner retries after a refused save", async () => {
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const warning = vi.spyOn(toast, "error");
      onTestFinished(() => {
        warning.mockRestore();
      });
      const { rawContent, page, handed } = handOffAnnotatedBoundSend("browser");
      await ownBeforeBlocking(handed.id);
      const unblock = locks.refuseRequests();
      onTestFinished(unblock);
      const key = pendingRecordKey(handed.id);
      const completed = Promise.withResolvers<void>();
      const receipts: string[] = [];
      onTestFinished(
        useStoppedSandboxSendReceiptStore.subscribe((next, prior) => {
          for (const [id, receipt] of Object.entries(next.receipts)) {
            if (receipt === prior.receipts[id]) continue;
            receipts.push(id);
            completed.resolve();
          }
        }),
      );
      expect(
        await returnPendingSandboxMessage(handed.id, false, false),
      ).toEqual({ kind: "none" });
      expect(localStorage.getItem(key)).toContain("returnRequested");
      expect(
        usePendingSandboxSendStore.getState().sends[handed.id]?.returnRequested,
      ).toMatchObject({ saveInDrafts: false });
      expect(receipts).toEqual([]);
      const retry = savedReturnRetry();
      unblock();
      await act(async () => {
        retry();
        retry();
        await completed.promise;
        await requireAccountStorageLock(() => undefined);
      });
      expect(localStorage.getItem(key)).toBe("null");
      const restored =
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("existing-chat"))
        ];
      expect(restored?.content).toEqual(rawContent);
      expect(restored?.browserAnnotations).toEqual([page]);
      expect(durableChatRow("user-1")).toMatchObject({
        content: rawContent,
        browserAnnotations: [{ annotationId: page.annotationId }],
      });
      expect(receipts).toEqual([handed.id]);
    });

    describe("with a canvas card", () => {
      beforeEach(() => {
        sessionStorage.clear();
      });
      const chatKey = (): string => chatDraftKey(epic1Chat("existing-chat"));

      function sidecarCards(): string[] {
        const { drafts } = useComposerDraftStore.getState();
        return Object.entries(readWindowCanvasRecords()).flatMap(
          ([location, cards]) =>
            canvasDraftKey(location, drafts) === chatKey()
              ? (cards ?? []).map((card) => card.annotationId)
              : [],
        );
      }

      function strandedInSession(imageHash: string): string[] {
        return Object.keys(sessionStorage).filter((key) =>
          (sessionStorage.getItem(key) ?? "").includes(imageHash),
        );
      }

      it("keeps the card off a sibling that fills the chat before the grant, and keeps the message", async () => {
        const locks = installFakeWebLocks();
        onTestFinished(locks.restore);
        const { page, handed, captureHash, rawContent } =
          handOffAnnotatedBoundSend("canvas");
        await ownBeforeBlocking(handed.id);
        const release = locks.holdGrants();
        onTestFinished(release);
        const key = pendingRecordKey(handed.id);
        const attempt = returnPendingSandboxMessage(handed.id, false, false);
        expect(localStorage.getItem(key)).toContain("returnRequested");
        // The card is not in the window's sidecar before its grant.
        expect(sidecarCards()).toEqual([]);
        expect(strandedInSession(captureHash)).toEqual([]);

        // While the returned message is held, a second card is added to it.
        const address = epic1Chat("existing-chat");
        const second: BrowserAnnotationRecord = {
          ...page,
          annotationId: "second-capture",
          imageHash: "d".repeat(64),
        };
        act(() => {
          useComposerDraftStore
            .getState()
            .addBrowserAnnotation(address, second);
        });
        const cardIds = (): string[] =>
          (
            useComposerDraftStore.getState().drafts[chatKey()]
              ?.browserAnnotations ?? []
          )
            .map((card) => card.annotationId)
            .sort();
        expect(cardIds()).toEqual([second.annotationId]);

        // A second tab writes a distinct draft, not an edit of the waiting return.
        const held = useComposerDraftStore.getState().drafts[chatKey()];
        if (!held?.draftId) throw new Error("Missing chat return");
        const stamped = stampDraftKey("user-1", chatKey());
        const rowKey = phoneDraftRowKey(
          persistKey(STORE_KEYS.composerDraftByTask),
          "user-1",
          "drafts",
          stamped,
        );
        const sibling = {
          ...held,
          draftId: "sibling-f",
          content: OCCUPIED_NEW_CHAT_CONTENT,
          browserAnnotations: [],
        };
        localStorage.setItem(
          rowKey,
          JSON.stringify({ state: { drafts: { [stamped]: sibling } } }),
        );
        release();
        expect(await attempt).toEqual({ kind: "none" });
        await requireAccountStorageLock(() => undefined);
        const expectSibling = () => {
          expect(
            useComposerDraftStore.getState().drafts[chatKey()],
          ).toMatchObject({
            draftId: "sibling-f",
            content: OCCUPIED_NEW_CHAT_CONTENT,
            browserAnnotations: [],
          });
          expect(sidecarCards()).toEqual([]);
        };
        expectSibling();
        await useComposerDraftStore.persist.rehydrate();
        expectSibling();
        expect(durableChatRow("user-1")).toMatchObject({
          draftId: "sibling-f",
          content: OCCUPIED_NEW_CHAT_CONTENT,
          browserAnnotations: [],
        });
        expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual(
          {},
        );
        expect(localStorage.getItem(key)).toBe("null");
        expect(useLandingDraftStore.getState().drafts).toEqual([]);

        // The sibling then adds a card of its own, which stays its own.
        const siblings: BrowserAnnotationRecord = {
          ...page,
          annotationId: "sibling-capture",
          imageHash: "e".repeat(64),
        };
        act(() => {
          useComposerDraftStore
            .getState()
            .addBrowserAnnotation(address, siblings);
        });
        await requireAccountStorageLock(() => undefined);
        expect(cardIds()).toEqual([siblings.annotationId]);
        expect(sidecarCards()).toEqual([siblings.annotationId]);

        // When the sibling frees the slot, recovery reunites only this
        // window's two cards with their own document, and not the sibling's.
        localStorage.removeItem(rowKey);
        await useComposerDraftStore.persist.rehydrate();
        await requireAccountStorageLock(() => undefined);
        const both = [page.annotationId, second.annotationId].sort();
        const expectReunited = () => {
          expect(
            useComposerDraftStore.getState().drafts[chatKey()],
          ).toMatchObject({
            draftId: held.draftId,
            content: rawContent,
          });
          expect(cardIds()).toEqual(both);
          expect(sidecarCards().sort()).toEqual(both);
        };
        expectReunited();
        // Each card comes back once through a reload, and the sibling's does not.
        await reloadPendingSandboxStores();
        await useComposerDraftStore.persist.rehydrate();
        await requireAccountStorageLock(() => undefined);
        expectReunited();
        expect(sidecarCards()).not.toContain(siblings.annotationId);
        expect(createChatCalls()).toEqual([]);
      });

      it("keeps both cards on the held draft through hash settlement, a caret move, the sibling's release and a reload when it holds a pending inline paste", async () => {
        const locks = installFakeWebLocks();
        onTestFinished(locks.restore);
        const { page, handed, rawContent } =
          handOffAnnotatedBoundSend("canvas");
        await ownBeforeBlocking(handed.id);
        const release = locks.holdGrants();
        onTestFinished(release);
        const key = pendingRecordKey(handed.id);
        const attempt = returnPendingSandboxMessage(handed.id, false, false);
        expect(localStorage.getItem(key)).toContain("returnRequested");
        const address = epic1Chat("existing-chat");
        const second: BrowserAnnotationRecord = {
          ...page,
          annotationId: "second-capture",
          imageHash: "d".repeat(64),
        };
        const both = [page.annotationId, second.annotationId].sort();
        const cardIds = (): string[] =>
          (
            useComposerDraftStore.getState().drafts[chatKey()]
              ?.browserAnnotations ?? []
          )
            .map((card) => card.annotationId)
            .sort();
        act(() => {
          useComposerDraftStore
            .getState()
            .addBrowserAnnotation(address, second);
        });
        // A paste is still waiting on its hash: only memory holds its bytes.
        const pastedHash = "f".repeat(64);
        const pasted = (inline: boolean) =>
          appendImageAttachmentAtoms(rawContent, [
            {
              id: "pasted-image",
              fileName: "paste.png",
              hash: pastedHash,
              mimeType: "image/png",
              size: 4,
              b64content: inline ? "AQIDBA==" : null,
            },
          ]);
        act(() => {
          useComposerDraftStore
            .getState()
            .setSnapshot(address, pasted(true), { from: 1, to: 1 });
        });
        const held = useComposerDraftStore.getState().drafts[chatKey()];
        if (!held?.draftId) throw new Error("Missing chat return");
        expect(cardIds()).toEqual([second.annotationId]);

        // The sibling wins the saved row while this window holds the draft.
        const stamped = stampDraftKey("user-1", chatKey());
        const rowKey = phoneDraftRowKey(
          persistKey(STORE_KEYS.composerDraftByTask),
          "user-1",
          "drafts",
          stamped,
        );
        const sibling = {
          ...held,
          draftId: "sibling-f",
          content: OCCUPIED_NEW_CHAT_CONTENT,
          browserAnnotations: [],
        };
        localStorage.setItem(
          rowKey,
          JSON.stringify({ state: { drafts: { [stamped]: sibling } } }),
        );
        release();
        expect(await attempt).toEqual({ kind: "none" });
        await requireAccountStorageLock(() => undefined);
        expect(localStorage.getItem(key)).toBe("null");
        expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual(
          {},
        );
        // The held draft is still what this window shows, with its cards.
        const expectHeld = () => {
          expect(
            useComposerDraftStore.getState().drafts[chatKey()]?.draftId,
          ).toBe(held.draftId);
          expect(cardIds()).toEqual(both);
          expect(sidecarCards().sort()).toEqual(both);
        };
        expectHeld();

        // The paste's hash settles, then the caret moves.
        act(() => {
          useComposerDraftStore
            .getState()
            .setSnapshot(address, pasted(false), { from: 1, to: 1 });
        });
        await requireAccountStorageLock(() => undefined);
        expectHeld();
        act(() => {
          useComposerDraftStore
            .getState()
            .setSelection(address, { from: 2, to: 2 }, SANDBOX_HOST);
        });
        await requireAccountStorageLock(() => undefined);
        expectHeld();

        // The sibling releases the slot; each card comes back once, through
        // a reload too.
        localStorage.removeItem(rowKey);
        await act(async () => {
          await useComposerDraftStore.persist.rehydrate();
        });
        await requireAccountStorageLock(() => undefined);
        expectHeld();
        expect(durableChatRow("user-1")).toMatchObject({
          draftId: held.draftId,
          content: pasted(false),
        });
        await reloadPendingSandboxStores();
        await act(async () => {
          await useComposerDraftStore.persist.rehydrate();
        });
        await requireAccountStorageLock(() => undefined);
        expect(cardIds()).toEqual(both);
        expect(sidecarCards().sort()).toEqual(both);
        expect(createChatCalls()).toEqual([]);
      });

      it("leaves no sidecar for another account when the owner signs out before the grant, and returns the card once to the owner", async () => {
        const locks = installFakeWebLocks();
        onTestFinished(locks.restore);
        const { rawContent, page, handed, captureHash } =
          handOffAnnotatedBoundSend("canvas");
        await ownBeforeBlocking(handed.id);
        const release = locks.holdGrants();
        onTestFinished(release);
        const key = pendingRecordKey(handed.id);
        const attempt = returnPendingSandboxMessage(handed.id, false, false);
        const kept = localStorage.getItem(key);
        expect(kept).toContain("returnRequested");
        expect(sidecarCards()).toEqual([]);
        expect(strandedInSession(captureHash)).toEqual([]);

        signInAsOtherAccount();
        release();
        expect(await attempt).toEqual({ kind: "none" });
        await requireAccountStorageLock(() => undefined);

        expect(localStorage.getItem(key)).toBe(kept);
        expect(sidecarCards()).toEqual([]);
        expect(strandedInSession(captureHash)).toEqual([]);
        expect(
          useComposerDraftStore.getState().drafts[chatKey()]
            ?.browserAnnotations ?? [],
        ).toEqual([]);

        await reloadPendingSandboxStores();
        act(() => userSignedIn());
        const resumed = await resumePendingSandboxMessageReturn(handed.id);

        expect(resumed).toMatchObject({
          kind: "chat",
          chatId: "existing-chat",
        });
        expect(
          useComposerDraftStore.getState().drafts[chatKey()]?.content,
        ).toEqual(rawContent);
        expect(sidecarCards()).toEqual([page.annotationId]);
        // A lone sidecar must not make the chat read as occupied.
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(localStorage.getItem(key)).toBe("null");
        expect(
          Object.keys(useStoppedSandboxSendReceiptStore.getState().receipts),
        ).toEqual([handed.id]);
      });

      it("repairs the card from the retained send after only the session write was refused, and keeps the person's edit", async () => {
        const locks = installFakeWebLocks();
        onTestFinished(locks.restore);
        const { rawContent, page, handed } =
          handOffAnnotatedBoundSend("canvas");
        await ownBeforeBlocking(handed.id);
        const key = pendingRecordKey(handed.id);
        const write = localStorage.setItem.bind(localStorage);
        const refuse = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, name, value) {
            if (this === window.sessionStorage)
              throw new Error("session storage is full");
            write(name, value);
          });
        onTestFinished(() => {
          refuse.mockRestore();
        });

        expect(
          await returnPendingSandboxMessage(handed.id, false, false),
        ).toEqual({ kind: "none" });

        // The chat holds the text, its row committed, without the card, and
        // the send stays so a replay can attach it.
        expect(
          useComposerDraftStore.getState().drafts[chatKey()]?.content,
        ).toEqual(rawContent);
        expect(localStorage.getItem(key)).not.toBe("null");
        expect(localStorage.getItem(key)).toContain(page.annotationId);
        expect(sidecarCards()).toEqual([]);

        // Editing while session storage is still unavailable must not mask a broken replay.
        act(() => {
          useComposerDraftStore
            .getState()
            .replaceDraft(
              epic1Chat("existing-chat"),
              OCCUPIED_NEW_CHAT_CONTENT,
              null,
            );
        });
        await requireAccountStorageLock(() => undefined);
        await useComposerDraftStore.persist.rehydrate();
        expect(sidecarCards()).toEqual([]);
        refuse.mockRestore();
        const replayed = await resumePendingSandboxMessageReturn(handed.id);

        expect(replayed).toMatchObject({
          kind: "chat",
          chatId: "existing-chat",
        });
        const shown = useComposerDraftStore.getState().drafts[chatKey()];
        expect(shown?.content).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
        expect(shown?.browserAnnotations).toEqual([page]);
        expect(sidecarCards()).toEqual([page.annotationId]);
        expect(localStorage.getItem(key)).toBe("null");
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        // Another replay adds no second card and keeps the newer edit.
        await resumePendingSandboxMessageReturn(handed.id);
        await useComposerDraftStore.persist.rehydrate();
        expect(
          useComposerDraftStore.getState().drafts[chatKey()]
            ?.browserAnnotations,
        ).toEqual([page]);
        expect(sidecarCards()).toEqual([page.annotationId]);
        expect(
          useComposerDraftStore.getState().drafts[chatKey()]?.content,
        ).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
        expect(
          Object.keys(useStoppedSandboxSendReceiptStore.getState().receipts),
        ).toEqual([handed.id]);
      });
    });

    it("returns nothing when a sibling tab clears drafts while the return waits for its grant", async () => {
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const { page, handed } = handOffAnnotatedBoundSend("browser");
      await ownBeforeBlocking(handed.id);
      const release = locks.holdGrants();
      onTestFinished(release);
      const key = pendingRecordKey(handed.id);
      const receipts: string[] = [];
      onTestFinished(
        useStoppedSandboxSendReceiptStore.subscribe((next, prior) => {
          for (const id of Object.keys(next.receipts))
            if (next.receipts[id] !== prior.receipts[id]) receipts.push(id);
        }),
      );
      const attempt = returnPendingSandboxMessage(handed.id, false, false);
      // The return is requested and owned before the sibling clears.
      expect(localStorage.getItem(key)).toContain("returnRequested");
      expect(
        usePendingSandboxSendStore.getState().sends[handed.id]?.returnRequested,
      ).toMatchObject({ saveInDrafts: false });

      // The sibling's sweep and its new lifetime token reach this tab while
      // its own grant is still queued.
      localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, "sibling-clear");
      window.dispatchEvent(
        new StorageEvent("storage", {
          storageArea: localStorage,
          key: phoneDraftLifetimeKey,
          newValue: "sibling-clear",
        }),
      );
      release();
      expect(await attempt).toEqual({ kind: "none" });
      await requireAccountStorageLock(() => undefined);
      await reloadPendingSandboxStores();
      act(() => userSignedIn());

      expect(localStorage.getItem(key) ?? "null").toBe("null");
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(durableChatRow("user-1")).toBeNull();
      expect(savedCopiesOf(page.annotationId)).toEqual([]);
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat("existing-chat"))
        ],
      ).toBeUndefined();
      expect(receipts).toEqual([]);
      expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
      expect(createChatCalls()).toEqual([]);
    });
  });

  const OCCUPIED_CHAT_DOC = {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text: "keep my newer draft" }],
      },
    ],
  };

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
      answerSandboxRows([rowIn("awake")], FRESH);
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
        const restoreLocks = await installLocksAndHydrateComposer();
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
      const restoreLocks = await installLocksAndHydrateComposer();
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

    it.each(["chat", "drafts"])(
      "Choose a model opens only the receiving chat picker after return to %s",
      async (destination) => {
        const restoreLocks = await installLocksAndHydrateComposer();
        const openForHarness = vi.fn();
        const unrelated = vi.fn();
        const picker = {
          toggle: () => undefined,
          openForHarness,
          getSurfaceKey: () => "chat:epic-1:existing-chat",
          getSelectionSummary: () => null,
        };
        const unregister = registerActiveModelPicker(picker);
        const unregisterOther = registerActiveModelPicker({
          ...picker,
          getSurfaceKey: () => "chat:epic-1:other",
          openForHarness: unrelated,
        });
        let releaseHold: () => void = () => undefined;
        try {
          if (destination === "drafts") {
            useComposerDraftStore
              .getState()
              .replaceDraft(
                epic1Chat("existing-chat"),
                OCCUPIED_CHAT_DOC,
                null,
              );
            handoffHold.held = new Promise<void>((resolve) => {
              releaseHold = resolve;
            });
          }
          seedRefused(CODEX_MISSING_FROM_HOST);
          mountInChat();
          const line = await refusalLine({ kind: "no-provider" });
          fireEvent.click(
            await within(line).findByRole("button", { name: "Choose a model" }),
          );
          expect(unrelated).not.toHaveBeenCalled();
          if (destination === "drafts") {
            expect(openForHarness).not.toHaveBeenCalled();
            releaseHold();
            await screen.findByRole("button", { name: "Open draft" });
            expect(openForHarness).not.toHaveBeenCalled();
          } else {
            await waitFor(() =>
              expect(openForHarness).toHaveBeenCalledWith("traycer"),
            );
          }
          expect(unrelated).not.toHaveBeenCalled();
          expect(usePendingSandboxSendStore.getState().sends).toEqual({});
          expect(
            useComposerDraftStore.getState().drafts[
              chatDraftKey(epic1Chat("existing-chat"))
            ]?.content,
          ).toEqual(
            destination === "drafts" ? OCCUPIED_CHAT_DOC : MESSAGE_CONTENT,
          );
        } finally {
          releaseHold();
          unregisterOther();
          unregister();
          restoreLocks();
        }
      },
    );
  });

  describe("cancelling while its sandbox rests", () => {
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
      // Cancel is an exit of a failed or timed-out wake only: the
      // failure is on the stage before mount, which also auto-expands it.
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "timed-out", step: "booting" },
      });
    }

    afterEach(() => {
      handoffHold.held = null;
    });

    it("returns the message to the chat's composer on its own when the sandbox rests, and never sends", async () => {
      const restoreLocks = await installLocksAndHydrateComposer();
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
      const restoreLocks = await installLocksAndHydrateComposer();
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
            "Your message wasn't sent. It's saved in your drafts.",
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

    it("resumes a return that was requested before a reload: saves the draft, never wakes or sends it", async () => {
      const restoreLocks = await installLocksAndHydrateComposer();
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
        const restoreLocks = await installLocksAndHydrateComposer();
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

    function seedAwakeMessage(sendId: string): void {
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { id: sendId, request: MESSAGE_REQUEST },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      answerSandboxRows([rowIn("awake")], FRESH);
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

    it("does not send a claimed chat message when a live negative settings receipt arrives before the session opens", async () => {
      seedAwakeMessage(SEND_ID);
      mount();

      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toMatchObject({ status: "sending" });
      });
      expect(sendFrames()).toEqual([]);

      // Simulate a negative poll landing in QueryCache before React re-renders.
      mocks.settingsStatus = {
        principal: { kind: "personal" },
        items: [{ kind: "variable", status: "failed" }],
      };
      mocks.settingsReady = false;

      act(() => {
        session.openAsOwner();
      });
      await settleAsyncWork();
      expect(sendFrames()).toEqual([]);

      answerReadySettings();
      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
    });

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
      answerSandboxRows([rowIn("awake")], FRESH);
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

    it.each([
      {
        outcome: "delivered",
        answer: (actionId: string) => session.acknowledgeSend(actionId),
      },
      {
        outcome: "refused",
        answer: (actionId: string) =>
          session.rejectSend(actionId, "the host refused it", null),
      },
    ])(
      "logs one $outcome line for a held message, timed from when the chat issued it",
      async ({ outcome, answer }) => {
        const { lines } = deliveryLines();
        const sendId = `send-timing-message-${outcome}`;
        seedAwakeMessage(sendId);
        session.openAsOwner();
        mount();
        await waitFor(() => {
          expect(sendFrames()).toHaveLength(1);
        });

        act(() => answer(onlyPendingActionId()));

        await waitFor(() => {
          expect(lines()).toHaveLength(1);
        });
        await settleAsyncWork();
        expect(lines()).toEqual([
          expect.objectContaining({ pendingId: sendId, outcome }),
        ]);
        const line = lines()[0];
        if (outcome === "refused") {
          expect(line).toHaveProperty("answerMs");
          expect(line).not.toHaveProperty("receiptMs");
          return;
        }
        const { issueMs, answerMs, receiptMs, totalMs } = z
          .object({
            issueMs: z.number(),
            answerMs: z.number(),
            receiptMs: z.number(),
            totalMs: z.number(),
          })
          .parse(line);
        expect([issueMs, answerMs, receiptMs, totalMs]).toEqual(
          [issueMs, answerMs, receiptMs, totalMs].toSorted((a, b) => a - b),
        );
      },
    );

    it("keeps the one failed line of a message whose acceptance shows only after a reconnect", async () => {
      const { lines } = deliveryLines();
      seedAwakeMessage("send-timing-reconnect");
      session.openAsOwner();
      mount();
      await waitFor(() => {
        expect(sendFrames()).toHaveLength(1);
      });
      const first = sendFrames()[0];
      const actionId = onlyPendingActionId();

      act(() => session.dropConnection());
      await waitFor(() => {
        expect(lines()).toEqual([
          expect.objectContaining({
            pendingId: "send-timing-reconnect",
            outcome: "failed",
          }),
        ]);
      });

      act(() => session.emitConnectionOpen());
      expect(sendFrames()).toEqual([first]);
      act(() => session.acknowledgeSend(actionId));
      await waitFor(() => {
        const { sends } = usePendingSandboxSendStore.getState();
        expect(
          Object.hasOwn(sends, "send-timing-reconnect") &&
            sends["send-timing-reconnect"].delivery === null,
        ).toBe(false);
      });
      await settleAsyncWork();
      expect(lines()).toHaveLength(1);
      expect(sendFrames()).toEqual([first]);
    });

    it("sends the one message through the chat's own session and keeps the record until the host accepts it", async () => {
      seedAwakeMessage(SEND_ID);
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

    it("orders a direct store send after the seeded sandbox send (does not exercise the message box's parked row)", async () => {
      const seededId = "seeded-store-order";
      seedAwakeMessage(seededId);
      session.openAsOwner();
      mount();

      await waitFor(() => expect(sendFrames()).toHaveLength(1));
      const seeded = sendFrames()[0];
      const seededActionId = onlyPendingActionId();
      const seededMessage =
        usePendingSandboxSendStore.getState().sends[seededId]?.dispatch?.input
          .initialMessage;
      if (seededMessage === undefined || seededMessage === null)
        throw new Error("expected the seeded dispatch message");
      expect(seeded.messageId).toBe(seededMessage.messageId);
      expect(seeded.clientActionId).toBe(seededActionId);

      const later = session.handle.store.getState().sendMessage({
        content: sendable(MESSAGE_CONTENT),
        sender: { type: "user", userId: "user-1" },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: MESSAGE_CONTENT, browserAnnotations: [] },
      });
      if (later === null) throw new Error("expected the direct store send");
      await waitFor(() => expect(sendFrames()).toHaveLength(2));

      const [first, second] = sendFrames();
      expect(first).toBe(seeded);
      expect(second.messageId).toBe(later.messageId);
      expect(second.clientActionId).toBe(later.clientActionId);
      expect(second.content).toEqual(sendable(MESSAGE_CONTENT));
      expect(
        sendFrames().filter(
          (frame) => frame.messageId === seededMessage.messageId,
        ),
      ).toHaveLength(1);
    });

    it("sends nothing while the dispatch host's context is another account's, and sends once it is the owner's", async () => {
      seedAwakeMessage(SEND_ID);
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
      seedAwakeMessage(SEND_ID);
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
      [
        CHAT_NOT_CHECKED_CODE,
        chatPowersNotice("unchecked", "chat"),
        "Report issue",
      ],
      ["CHAT_BEING_UPDATED", chatPowersNotice("updating", "chat"), null],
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
        seedAwakeMessage(SEND_ID);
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
        [
          CHAT_NOT_CHECKED_CODE,
          "unchecked",
          "Report issue",
          `Couldn't finish checking this ${noun}`,
        ],
        ["CHAT_BEING_UPDATED", "updating", null, null],
      ] as const)(
        "names it in a %s refusal's toast and in its report",
        async (code, powers, report, reportTitle) => {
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
          seedAwakeMessage(SEND_ID);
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
          expect(reportTitleOfToast(options)).toBe(reportTitle);
        },
      );

      it("names it in the older-computer toast", async () => {
        seedAwakeMessage(SEND_ID);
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
      seedAwakeMessage(SEND_ID);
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

    it("keeps a message whose file a team's computer cannot be given unsent, and asks again on Retry", async () => {
      installHostDirectoryRows([
        {
          ...sandboxHostEntry(SANDBOX_HOST, { id: "team-1", name: "Team" }),
          version: MINIMUM_HOST_VERSION,
        },
      ]);
      onTestFinished(() => resetHostDirectoryRows());
      const file = await deviceFile("a.csv");
      const content = docOfDeviceFiles([file]);
      mocks.lackedFiles = [file.hash];
      seed({
        ...SEEDED,
        target: {
          ...RESUME_TARGET,
          configuration: { kind: "team", teamId: "team-1", teamName: "Team" },
        },
        send: { id: SEND_ID, request: MESSAGE_REQUEST, content },
        phase: "handoff",
        created: true,
      });
      mocks.wake.mockResolvedValue({ kind: "awake" });
      answerSandboxRows([rowIn("awake")], FRESH);
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      answerHost(SANDBOX_HOST, CODEX_READY);
      session.openAsOwner();
      mountInChat();

      const retry = await screen.findByTestId("sandbox-refusal-send-again");
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
      const kept = usePendingSandboxSendStore.getState().sends[SEND_ID];
      expect(kept.id).toBe(SEND_ID);
      expect(kept.dispatch ?? null).toBeNull();
      expect(sendFrames()).toEqual([]);
      const asked = ["drafts.findFiles", `drafts.readFile:${file.hash}`];
      expect(mocks.wire).toEqual(asked);

      mocks.lackedFiles = [];
      fireEvent.click(retry);

      await waitFor(() => expect(sendFrames()).toHaveLength(1));
      expect(mocks.wire).toEqual([...asked, "drafts.findFiles"]);
    });

    it("keeps its own rejection when an ordinary send already holds the restoration slot: one Not sent, no retry, the first send's restoration untouched, no duplicate recovery copy", async () => {
      seedAwakeMessage(SEND_ID);
      session.openAsOwner();
      const ordinary = session.handle.store.getState().sendMessage({
        content: sendable(MESSAGE_CONTENT),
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
      const framesBeforeRefusal = sendFrames();
      const [ordinaryFrame, boundFrame] = framesBeforeRefusal;
      expect(ordinaryFrame.clientActionId).toBe(ordinary.clientActionId);
      expect(boundFrame.messageId).toEqual(expect.any(String));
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
      expect(sendFrames()).toEqual(framesBeforeRefusal);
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
      answerSandboxRows([rowIn("awake")], FRESH);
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

    describe("with Auto picked after the press", () => {
      const ON_FULL_ACCESS = {
        ...PICKED_SETTINGS,
        permissionMode: "full_access",
      } as const;
      const ON_AUTO = { ...PICKED_SETTINGS, permissionMode: "auto" } as const;
      const CHAT = {
        userId: "user-1",
        epicId: "epic-1",
        chatId: "existing-chat",
        hostId: SANDBOX_HOST,
      };

      afterEach(() => {
        useKeptPicksStore.setState({ byChat: {} });
      });

      function running(
        settings: MessageSessionChatView["settings"],
        queue: MessageSessionChatView["queue"],
      ): MessageSessionChatView {
        return {
          settings,
          queue,
          runStatus: "running",
          activeTurn: {
            agentMode: "regular",
            sameTurnSteeringSupported: false,
            turnId: "turn-running",
            status: "running",
            harnessId: "codex",
            model: PICKED_SETTINGS.model,
            profileId: null,
            userMessageId: "message-running",
            startedAt: 2,
            updatedAt: 2,
            reasoningEffort: null,
            serviceTier: null,
          },
          turnInProgress: true,
          pendingApprovals: [],
          ...EMPTY_CHAT_RECORD,
        };
      }

      const AUTO_PICK = { agent: null, permissionMode: "auto" } as const;
      const EVERY_MODE = ["supervised", "full_access", "auto"] as const;

      /**
       * Presses on Full access, picks, and lets the host take the message.
       * `modes` are those the host lists for the chat's provider.
       */
      async function sendThenAccept(
        pick: KeptPick,
        modes: ReadonlyArray<"supervised" | "full_access" | "auto">,
      ): Promise<string> {
        session = createMessageSessionHarness({
          ...CHAT,
          settings: ON_FULL_ACCESS,
        });
        sessionBridge.handle = session.handle;
        seed({
          ...SEEDED,
          target: RESUME_TARGET,
          send: { request: MESSAGE_REQUEST, settings: ON_FULL_ACCESS },
          phase: "handoff",
          created: true,
        });
        useKeptPicksStore.getState().keep(CHAT, pick, ON_FULL_ACCESS, null);
        mocks.wake.mockResolvedValue({ kind: "awake" });
        answerSandboxRows([rowIn("awake")], FRESH);
        mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
        answerHost(SANDBOX_HOST, {
          ...CODEX_READY,
          harnesses: [
            harnessRow("codex", { supportedPermissionModes: [...modes] }),
          ],
        });
        session.openAsOwner();
        mountWithoutTask();
        await waitFor(() => {
          expect(sendFrames()).toHaveLength(1);
        });
        const [frame] = sendFrames();
        expect(frame.settings.permissionMode).toBe("full_access");
        act(() => session.acknowledgeSend(onlyPendingActionId()));
        return frame.messageId;
      }

      function turnModes() {
        return session.sent.flatMap((frame) =>
          frame.kind === "activePermissionModeUpdate"
            ? [frame.permissionMode]
            : [],
        );
      }

      function acceptTurnMode(): void {
        const frame = session.sent.find(
          (sentFrame) => sentFrame.kind === "activePermissionModeUpdate",
        );
        if (frame === undefined) throw new Error("the turn was told nothing");
        act(() =>
          session.answerAction(
            frame.clientActionId,
            "activePermissionModeUpdate",
            "accepted",
          ),
        );
      }

      /** Until the chat itself was asked to go on Auto. */
      async function chatIsPutOnAuto(): Promise<void> {
        await waitFor(() =>
          expect(chatSettingsWrite.mutateAsync.mock.calls).toEqual([
            [
              {
                epicId: CHAT.epicId,
                chatId: CHAT.chatId,
                settings: ON_AUTO,
              },
            ],
          ]),
        );
      }

      it("sends the message on Full access, then puts its turn on Auto with no tile open", async () => {
        const messageId = await sendThenAccept(AUTO_PICK, EVERY_MODE);
        await chatIsPutOnAuto();

        act(() =>
          session.showChat(running(ON_AUTO, { status: "idle", items: [] })),
        );
        await waitFor(() => expect(turnModes()).toEqual(["auto"]));
        acceptTurnMode();
        act(() => session.startDelivery(messageId));

        await waitFor(() => expect(readKeptPicks(CHAT)).toBeNull());
        expect(turnModes()).toEqual(["auto"]);
      });

      it("puts the message queued behind a running turn, and that turn, on Auto", async () => {
        const messageId = await sendThenAccept(AUTO_PICK, EVERY_MODE);
        await chatIsPutOnAuto();
        const queued: ChatQueuedPromptItem = {
          kind: "prompt",
          queueItemId: "queued",
          messageId,
          message: {
            kind: "user",
            content: MESSAGE_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "user-1" },
          settings: ON_FULL_ACCESS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        };

        act(() =>
          session.showChat(
            running(ON_AUTO, { status: "idle", items: [queued] }),
          ),
        );
        await waitFor(() => expect(turnModes()).toEqual(["auto"]));
        expect(
          session.sent.flatMap((frame) =>
            frame.kind === "queueSettingsUpdate"
              ? [[frame.queueItemId, frame.settings]]
              : [],
          ),
        ).toEqual([["queued", ON_AUTO]]);
        acceptTurnMode();
        act(() =>
          session.showChat(
            running(ON_AUTO, {
              status: "idle",
              items: [{ ...queued, settings: ON_AUTO, updatedAt: 2 }],
            }),
          ),
        );

        await waitFor(() => expect(readKeptPicks(CHAT)).toBeNull());
      });

      it("holds no session for the chat once its sandbox is asleep again", async () => {
        await sendThenAccept(AUTO_PICK, EVERY_MODE);
        await waitFor(() => expect(sessionBridge.holds).toBe(1));

        act(() => answerSandboxRows([rowIn("suspended")], FRESH + 1));

        await waitFor(() => expect(sessionBridge.holds).toBe(0));
        expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
      });

      it("gives the session back once it shows the chat's agent has no Auto, and keeps Auto", async () => {
        await sendThenAccept(AUTO_PICK, ["supervised", "full_access"]);
        await waitFor(() => expect(sessionBridge.holds).toBe(1));

        act(() =>
          session.showChat(
            running(ON_FULL_ACCESS, { status: "idle", items: [] }),
          ),
        );

        await waitFor(() => expect(sessionBridge.holds).toBe(0));
        expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
        expect(chatSettingsWrite.mutateAsync.mock.calls).toEqual([]);
      });

      it("gives the session back once the message is sent when only a model is kept", async () => {
        const messageId = await sendThenAccept(
          {
            agent: { ...agentOf(ON_FULL_ACCESS), model: "another-model" },
            permissionMode: null,
          },
          EVERY_MODE,
        );

        await waitFor(() =>
          expect(readKeptPicks(CHAT)?.sentMessage?.messageId).toBe(messageId),
        );
        await waitFor(() => expect(sessionBridge.holds).toBe(0));
      });
    });

    it("keeps the same message and action ids when the driver mounts again before any acknowledgement", async () => {
      seedAwakeMessage(SEND_ID);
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
              content: sendable(imageContent),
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
      annotationId: "capture-1",
      source: {
        kind: "canvas",
        artifactId: "board-1",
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

  function seedCapture(
    capture: BrowserAnnotationRecord,
    provision: boolean,
  ): void {
    seed({
      ...SEEDED,
      ...(provision ? { phase: "creating" as const, created: false } : {}),
      send: {
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [capture],
        },
      },
    });
  }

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
        "Update the host to start a bot with this capture.",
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

  const returnedOwnerKey = recordMapStorageKey(
    recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, "user-1"),
    JSON.stringify(["draftPatchesByEpicId", "@user-1/epic-1"]),
  );
  const pendingKey = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    SEND_ID,
  );

  function switchAwayFromCaptureOwner() {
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
  }

  async function failedCapture() {
    const restoreLocks = installImmediateExclusiveLocks();
    onTestFinished(restoreLocks);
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
    return { capture, useTask };
  }

  it.each(["held", "denied"] as const)(
    "retains a failed sandbox create's capture across sign-out and reload while the draft save is %s",
    async (mode) => {
      const { capture, useTask } = await failedCapture();
      const original = usePendingSandboxSendStore.getState().sends[SEND_ID];
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const unblock =
        mode === "held" ? locks.holdGrants() : locks.refuseRequests();
      onTestFinished(unblock);
      fireEvent.click(useTask);
      expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
      const id =
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.draftId;
      if (!id) throw new Error("The task did not accept the capture");
      const saving = pendingPhoneDraftWrite(id);
      expect(saving).not.toBeNull();
      if (mode === "denied") expect(await saving).toBe(false);
      expect(localStorage.getItem(returnedOwnerKey)).toBeNull();
      const held = localStorage.getItem(pendingKey);
      switchAwayFromCaptureOwner();
      unblock();
      expect(await saving).toBe(false);
      await requireAccountStorageLock(() => undefined);
      expect(readNewConversationAnnotations("epic-1")).toEqual([]);
      expect(localStorage.getItem(returnedOwnerKey)).toBeNull();
      expect(JSON.parse(held ?? "null")).toMatchObject({
        returnRequested: { saveInDrafts: false },
        userId: "user-1",
        delivery: null,
        request: { browserAnnotations: [capture] },
      });
      expect(localStorage.getItem(pendingKey)).toBe(held);
      expect(landingLiveImageRootHashes().has(capture.imageHash)).toBe(true);
      await reloadPendingSandboxStores();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
      ).toMatchObject({ saveInDrafts: false });
      act(() => userSignedIn());
      mount();
      await waitFor(() =>
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toBeUndefined(),
      );
      expect(localStorage.getItem(pendingKey)).toBe("null");
      expect(localStorage.getItem(returnedOwnerKey)).toContain(
        capture.imageHash,
      );
      switchAwayFromCaptureOwner();
      act(() => userSignedIn());
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content,
      ).toEqual(original.restoreContent ?? original.content);
      expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
      expect(landingLiveImageRootHashes().has(capture.imageHash)).toBe(true);
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
      expect(createChatCalls()).toEqual([]);
    },
  );

  it("retires the failed create once after typing into a held return", async () => {
    const { capture, useTask } = await failedCapture();
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const release = locks.holdGrants();
    onTestFinished(release);
    fireEvent.click(useTask);
    const resumed = resumePendingSandboxMessageReturn(SEND_ID);
    act(() =>
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT),
    );
    expect(localStorage.getItem(returnedOwnerKey)).toBeNull();
    await act(async () => {
      release();
      expect(await resumed).toMatchObject({ kind: "task", epicId: "epic-1" });
    });
    expect(localStorage.getItem(pendingKey)).toBe("null");
    await reloadPendingSandboxStores();
    switchAwayFromCaptureOwner();
    act(() => userSignedIn());
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content,
    ).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID],
    ).toBeUndefined();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("keeps an unrelated identical capture with different settings separate on return replay", async () => {
    const { capture, useTask } = await failedCapture();
    const original = usePendingSandboxSendStore.getState().sends[SEND_ID];
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const release = locks.holdGrants();
    onTestFinished(release);
    fireEvent.click(useTask);
    switchAwayFromCaptureOwner();
    release();
    await requireAccountStorageLock(() => undefined);
    await reloadPendingSandboxStores();
    act(() => userSignedIn());
    const modal = useNewConversationModalStore.getState();
    const settings = { ...PICKED_SETTINGS, model: "different" };
    modal.setContent("epic-1", original.restoreContent ?? original.content);
    modal.setSettings("epic-1", settings);
    setNewConversationAnnotations("epic-1", "user-1", [capture]);
    const before = await requireAccountStorageLock(() =>
      localStorage.getItem(returnedOwnerKey),
    );
    expect(before).toContain("different");
    mount();
    // The recovery draft hashes the crop's bytes first.
    await untilLanded(
      () =>
        !Object.hasOwn(usePendingSandboxSendStore.getState().sends, SEND_ID),
    );
    expect(localStorage.getItem(returnedOwnerKey)).toBe(before);
    const separate = useLandingDraftStore
      .getState()
      .drafts.find(
        (item) => item.id === pendingSandboxRecoveryDraftId(SEND_ID),
      );
    if (!separate)
      throw new Error("The original capture needs its own recovery draft");
    expect(
      imageNodes(separate.content).map((node) => node.attrs?.hash),
    ).toEqual([capture.imageHash]);
    expect(createChatCalls()).toEqual([]);
  });

  it("keeps a failed create through save denial until the owner retries in place", async () => {
    const { capture, useTask } = await failedCapture();
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const warning = vi.spyOn(toast, "error");
    onTestFinished(() => {
      warning.mockRestore();
    });
    const allow = locks.refuseRequests();
    fireEvent.click(useTask);
    const id =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId;
    if (!id) throw new Error("Missing task draft");
    expect(await pendingPhoneDraftWrite(id)).toBe(false);
    const retry = savedReturnRetry();
    expect(localStorage.getItem(pendingKey)).toContain(capture.imageHash);
    expect(localStorage.getItem(returnedOwnerKey)).toBeNull();
    const committed = Promise.withResolvers<void>();
    afterPhoneDraftSave(id, committed.resolve);
    allow();
    await act(async () => {
      retry();
      await committed.promise;
    });
    expect(localStorage.getItem(pendingKey)).toBe("null");
    expect(localStorage.getItem(returnedOwnerKey)).toContain(capture.imageHash);
    expect(createChatCalls()).toEqual([]);
  });

  it.each(["saved edit", "journaled edit", "other draft"] as const)(
    "honors a sibling's %s during delayed task recovery",
    async (mode) => {
      const { capture, useTask } = await failedCapture();
      const locks = installFakeWebLocks();
      onTestFinished(locks.restore);
      const release = locks.holdGrants();
      onTestFinished(release);
      fireEvent.click(useTask);
      const modal = useNewConversationModalStore;
      const held = modal.getState().draftPatchesByEpicId["epic-1"];
      if (!held?.draftId) throw new Error("No held draft");
      const key = "@user-1/epic-1";
      const field = "draftPatchesByEpicId";
      const sibling = {
        ...held,
        draftId: mode === "other draft" ? "sibling" : held.draftId,
        content: OCCUPIED_NEW_CHAT_CONTENT,
        generation: held.generation + 1,
        revision: held.revision + 1,
        captures: mode === "other draft" ? undefined : held.captures,
      };
      const value = JSON.stringify({ state: { [field]: { [key]: sibling } } });
      if (mode === "journaled edit") {
        const active = recordMapStorageKey(
          recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, "user-1"),
          JSON.stringify(["pending", "active"]),
        );
        localStorage.setItem(
          active,
          JSON.stringify({
            lifetime: "initial",
            changes: [
              {
                key,
                field,
                value,
                before: null,
                authored: true,
                fresh: "unused",
              },
            ],
          }),
        );
      } else localStorage.setItem(returnedOwnerKey, value);
      const returned = resumePendingSandboxMessageReturn(SEND_ID);
      await act(async () => {
        release();
        await returned;
      });
      expect(localStorage.getItem(pendingKey)).toBe("null");
      expect(localStorage.getItem(returnedOwnerKey)).toBe(value);
      switchAwayFromCaptureOwner();
      act(() => userSignedIn());
      expect(modal.getState().draftPatchesByEpicId["epic-1"]).toMatchObject({
        draftId: sibling.draftId,
        content: OCCUPIED_NEW_CHAT_CONTENT,
      });
      if (mode === "other draft") {
        expect(readNewConversationAnnotations("epic-1")).toEqual([]);
        await act(async () => {
          modal.getState().clearDraft("epic-1", null);
          await requireAccountStorageLock(() => undefined);
        });
        expect(modal.getState().draftPatchesByEpicId["epic-1"]).toMatchObject({
          draftId: held.draftId,
          content: held.content,
        });
      }
      expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(createChatCalls()).toEqual([]);
    },
  );

  it("drains a journaled return behind an occupied task before choosing another recovery", async () => {
    const { capture } = await failedCapture();
    const owner = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(owner.release);
    expect(await owner.ready).toBe(true);
    cleanup();
    const modal = useNewConversationModalStore;
    modal.getState().setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
    await requireAccountStorageLock(() => undefined);
    const sibling = modal.getState().draftPatchesByEpicId["epic-1"];
    if (!sibling?.draftId) throw new Error("Missing occupied draft");
    expect(
      usePendingSandboxSendStore
        .getState()
        .beginReturn(SEND_ID, false, null, false),
    ).toBe(true);
    const key = "@user-1/epic-1";
    const field = "draftPatchesByEpicId";
    const draftId = pendingSandboxRecoveryDraftId("new-chat:" + SEND_ID);
    const value = JSON.stringify({
      state: {
        [field]: {
          [key]: {
            ...sibling,
            draftId,
            content: MESSAGE_CONTENT,
            captures: { userId: "user-1", records: [capture] },
          },
        },
      },
    });
    const active = recordMapStorageKey(
      recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, "user-1"),
      JSON.stringify(["pending", "active"]),
    );
    localStorage.setItem(
      active,
      JSON.stringify({
        lifetime: "initial",
        changes: [
          { key, field, value, before: null, authored: true, fresh: draftId },
        ],
      }),
    );
    const locks = installFakeWebLocks();
    onTestFinished(locks.restore);
    const release = locks.holdGrants();
    onTestFinished(release);
    await modal.persist.rehydrate();
    expect(modal.getState().draftPatchesByEpicId["epic-1"]?.draftId).toBe(
      sibling.draftId,
    );
    const returned = resumePendingSandboxMessageReturn(SEND_ID);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested
        ?.saveInDrafts,
    ).toBe(false);
    release();
    await returned;
    expect(localStorage.getItem(active)).toBeNull();
    expect(localStorage.getItem(pendingKey)).toBe("null");
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    modal.getState().clearDraft("epic-1", null);
    await requireAccountStorageLock(() => undefined);
    expect(modal.getState().draftPatchesByEpicId["epic-1"]?.draftId).toBe(
      draftId,
    );
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    expect(createChatCalls()).toEqual([]);
  });

  it("returns a failed sandbox create's capture to the original owner's task draft across reload and sign-in", async () => {
    const { capture, useTask } = await failedCapture();
    fireEvent.click(useTask);
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    const saved = await requireAccountStorageLock(() =>
      localStorage.getItem(returnedOwnerKey),
    );
    if (saved === null) throw new Error("No durable new-chat draft");
    await waitFor(() =>
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeUndefined(),
    );
    switchAwayFromCaptureOwner();
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    expect(localStorage.getItem(returnedOwnerKey)).toBe(saved);
    await act(async () => {
      useNewConversationModalStore.getState().resetForTests();
      localStorage.setItem(returnedOwnerKey, saved);
      await useNewConversationModalStore.persist.rehydrate();
    });
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    act(() => userSignedIn());
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
    expect(landingLiveImageRootHashes().has(capture.imageHash)).toBe(true);
  });

  it("returns a staged new chat's original document and canvas card", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    const capture = await capturedMessage("png");
    const rawContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "/review this" }],
        },
      ],
    };
    const submittedContent = buildSubmittedChatJSONContent(rawContent, null);
    expect(submittedContent.content?.[0]?.content?.[0]?.type).toBe(
      "slashCommand",
    );
    seed({
      ...SEEDED,
      send: {
        content: submittedContent,
        restoreContent: rawContent,
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [capture],
        },
      },
      phase: "creating",
      created: false,
    });
    const ownership = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(ownership.release);
    await ownership.ready;
    returnPendingSandboxSend(SEND_ID);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content,
    ).toEqual(rawContent);
    expect(readNewConversationAnnotations("epic-1")).toEqual([capture]);
  });

  it.each(["Save in Drafts", "occupied task draft"] as const)(
    "keeps the crop, caption and source when returning through %s",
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
      expect(
        imageNodes(recovered.content).map((node) => node.attrs?.hash),
      ).toEqual([capture.imageHash]);
      const caption = composerDisplayPlainText(recovered.content);
      expect(caption).toContain(
        destination === "Save in Drafts"
          ? "Check this element — Details — https://example.test/details"
          : "Check this element — Board — board.html",
      );
      expect(caption).toContain("The capture is kept as an image.");
      if (destination === "occupied task draft")
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
            ?.content,
        ).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
    },
  );

  it.each([
    { sent: { accountFollowsDefault: true as const }, followsDefault: true },
    { sent: {}, followsDefault: false },
  ])(
    "gives a stopped capture's draft the default-account rule: $followsDefault",
    async ({ sent, followsDefault }) => {
      onTestFinished(installImmediateExclusiveLocks());
      const capture = await capturedMessage("png");
      seed({
        ...SEEDED,
        send: {
          ...sent,
          request: {
            kind: "chat",
            parentId: null,
            placement: null,
            browserAnnotations: [capture],
          },
        },
      });
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      // Newer text in the box, so the message goes to Drafts.
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
      mount();

      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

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
      expect(
        imageNodes(recovered.content).map((node) => node.attrs?.hash),
      ).toEqual([capture.imageHash]);
      expect(recovered.accountFollowsDefault).toBe(followsDefault);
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
      expect(
        recovered().map((draft) =>
          imageNodes(draft.content).map((node) => node.attrs?.hash),
        ),
      ).toEqual([[hash]]);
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
    const resolveClient = hostClients.useHostClientForHostId;
    const byHost = vi
      .spyOn(hostClients, "useHostClientForHostId")
      .mockImplementation((hostId) =>
        hostId === SANDBOX_HOST ? targetClient : resolveClient(hostId),
      );
    const useCreate = vi
      .spyOn(epicChatMutations, "useEpicCreateChatForPendingSandbox")
      .mockImplementation(real.useEpicCreateChatForPendingSandbox);
    onTestFinished(() => {
      byHost.mockRestore();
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
        "Update the host to start a bot with this capture.",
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

  async function seedUnsentImage(step: "booting" | "applying") {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    seed({ ...SEEDED, send: { content: withImage(hash) }, phase: "creating" });
    useStagedSandboxStore.getState().report(SURFACE, { step });
    answerHost(SANDBOX_HOST, CODEX_READY);
    return hash;
  }

  function handOff(): void {
    act(() => {
      useStagedSandboxStore
        .getState()
        .report(SURFACE, { phase: "handoff", step: "delivering" });
    });
  }

  function watchFailedPuts(): () => boolean {
    const warn = vi.spyOn(appLogger, "warn");
    onTestFinished(() => warn.mockRestore());
    return () =>
      warn.mock.calls.some(
        ([message]) => message === "[draft-blobs] putBlob failed",
      );
  }

  it("uploads the image while the sandbox's settings apply, and does not send it again at delivery", async () => {
    const hash = await seedUnsentImage("applying");
    mount();

    await untilLanded(() => mocks.wire.length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`]);
    handOff();

    await untilLanded(() => createChatCalls().length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`, "epic.createChat"]);
    expect(sentMessage().attachmentsByHash).toBe(true);
  });

  it("sends an image again at delivery when its early upload failed", async () => {
    const hash = await seedUnsentImage("applying");
    const sandboxClient = hostClients.useHostClientForHostId(SANDBOX_HOST);
    if (sandboxClient === null) throw new Error("expected the sandbox client");
    const put = vi
      .spyOn(sandboxClient, "requestWithOptions")
      .mockRejectedValueOnce(new Error("relay dropped"));
    onTestFinished(() => put.mockRestore());
    const putFailed = watchFailedPuts();
    mount();

    await untilLanded(putFailed);
    handOff();

    await untilLanded(() => createChatCalls().length > 0);
    // The failed request never reached the wire; this is delivery's own.
    expect(put).toHaveBeenCalledTimes(2);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`, "epic.createChat"]);
    const { content, attachmentsByHash } = sentMessage();
    expect(attachmentsByHash).toBe(true);
    expect(imageNodes(content)[0].attrs?.hash).toBe(hash);
    expect(imageNodes(content)[0].attrs?.b64content).toBeUndefined();
  });

  it("starts no image upload while the sandbox is still booting", async () => {
    const hash = await seedUnsentImage("booting");
    // An upload's first step is this read, begun as soon as its effect runs.
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    onTestFinished(() => read.mockRestore());
    mount();

    // Delivery mounts only once this window owns the send; its model read is
    // the first sign of it.
    expect(mocks.modelReads).toEqual([]);
    await untilLanded(() => mocks.modelReads.length > 0);
    await settleAsyncWork();
    expect(read).not.toHaveBeenCalled();
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
    });
    await untilLanded(() => mocks.wire.length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`]);
  });

  /** Delivery has mounted and every effect it started has had its turn. */
  async function untilDeliverySettled(): Promise<void> {
    await untilLanded(() => mocks.modelReads.length > 0);
    await settleAsyncWork();
  }

  it.each([
    ["an existing sandbox", RESUME_TARGET],
    ["a team's new sandbox", TEAM_TARGET],
  ] as const)(
    "uploads no image to %s until delivery",
    async (_label, target) => {
      const hash = await putAndEnd(
        landingImageStore.startImageWrite(),
        IMAGE_BYTES,
      );
      seed({
        ...SEEDED,
        target,
        send: { content: withImage(hash) },
        phase: "creating",
      });
      useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
      answerHost(SANDBOX_HOST, CODEX_READY);
      const read = vi.spyOn(landingImageStore, "getImageBytes");
      onTestFinished(() => read.mockRestore());
      mount();

      await untilDeliverySettled();
      expect(read).not.toHaveBeenCalled();
      handOff();

      await untilLanded(() => createChatCalls().length > 0);
      expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`, "epic.createChat"]);
      expect(sentMessage().attachmentsByHash).toBe(true);
    },
  );

  /** An unsent message with an image, and an annotation with or without its own. */
  async function seedAnnotatedImage(crop: "crop.png" | null): Promise<string> {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    const annotation: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "annotation-1",
      source: {
        kind: "canvas",
        artifactId: "board-1",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: crop,
      imageHash: crop === null ? null : hash,
      droppedElementCount: 0,
    };
    seed({
      ...SEEDED,
      send: {
        content: withImage(hash),
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [annotation],
        },
      },
      phase: "creating",
    });
    useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
    answerHost(SANDBOX_HOST, CODEX_READY);
    return hash;
  }

  it("uploads no image early for a message with a captured image", async () => {
    await seedAnnotatedImage("crop.png");
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    onTestFinished(() => read.mockRestore());
    mount();

    await untilDeliverySettled();
    expect(read).not.toHaveBeenCalled();
    expect(mocks.wire).toEqual([]);
  });

  it("uploads the image early for a message whose browser annotation has no image of its own", async () => {
    const hash = await seedAnnotatedImage(null);
    mount();

    await untilLanded(() => mocks.wire.length > 0);
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`]);
  });

  it("gives the message back with its image on Stop after the early upload finished, creating nothing", async () => {
    onTestFinished(installImmediateExclusiveLocks());
    const hash = await seedUnsentImage("applying");
    const sandboxClient = hostClients.useHostClientForHostId(SANDBOX_HOST);
    if (sandboxClient === null) throw new Error("expected the sandbox client");
    const answerPut = sandboxClient.requestWithOptions.bind(sandboxClient);
    const release = Promise.withResolvers<void>();
    const put = vi
      .spyOn(sandboxClient, "requestWithOptions")
      .mockImplementationOnce(async (...args) => {
        await release.promise;
        return answerPut(...args);
      });
    onTestFinished(() => put.mockRestore());
    const putFailed = watchFailedPuts();
    mount();
    await untilLanded(() => put.mock.calls.length > 0);
    await untilDeliverySettled();
    expect(isDraftBlobConfirmed(SANDBOX_HOST, hash, "user-1")).toBe(false);
    release.resolve();
    await untilLanded(() => isDraftBlobConfirmed(SANDBOX_HOST, hash, "user-1"));

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content,
    ).toEqual(withImage(hash));
    expect(mocks.wire).toEqual([`drafts.putBlob:${hash}`]);
    expect(createChatCalls()).toEqual([]);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(putFailed()).toBe(false);
  });

  it("joins an early upload still on the wire at delivery, and sends the image inline when it then fails", async () => {
    await seedUnsentImage("applying");
    const sandboxClient = hostClients.useHostClientForHostId(SANDBOX_HOST);
    if (sandboxClient === null) throw new Error("expected the sandbox client");
    const entered = Promise.withResolvers<void>();
    const held = Promise.withResolvers<never>();
    const put = vi
      .spyOn(sandboxClient, "requestWithOptions")
      .mockImplementationOnce(() => {
        entered.resolve();
        return held.promise;
      });
    onTestFinished(() => put.mockRestore());
    mount();
    await entered.promise;

    handOff();
    await untilDeliverySettled();
    expect(createChatCalls()).toEqual([]);
    await act(async () => {
      held.reject(new Error("relay dropped"));
      await held.promise.catch(() => undefined);
    });

    await untilLanded(() => createChatCalls().length > 0);
    expect(put).toHaveBeenCalledOnce();
    const { content, attachmentsByHash } = sentMessage();
    expect(attachmentsByHash).toBe(false);
    expect(imageNodes(content)[0].attrs?.b64content).toEqual(
      expect.any(String),
    );
  });

  it("uploads no image while another account than the one that queued the message is signed in", async () => {
    await seedUnsentImage("applying");
    mocks.requestContextUserId = "user-b";
    const putFailed = watchFailedPuts();
    mount();

    await untilLanded(() => putFailed() || mocks.wire.length > 0);
    expect(mocks.wire).toEqual([]);
  });

  it.each([
    ["stable", "unchanged"],
    ["stable", "overlapping drivers"],
    ["remount", "full list pending"],
    ["remount", "full list answered"],
    ["session family", "before image"],
    ["setup admission", "before image"],
    ["session family", "after image"],
    ["setup admission", "after image"],
  ] as const)(
    "claims the current profile after image preparation (%s, %s)",
    async (change, answerOrder) => {
      const { content, held, read } = await holdImageRead();
      recordNegotiatedHostManifest(SANDBOX_HOST, {
        "epic.createChat": { major: 1, minor: 2 },
        "agent.gui.listHarnesses": { major: 1, minor: 0 },
        "providers.list": { major: 10, minor: 23 },
      });
      // Team uploads begin at handoff, after the first filtered read.
      seed({
        ...SEEDED,
        target: TEAM_TARGET,
        phase: "creating",
        send: {
          ...FOLLOWING_DEFAULT_WITH_CARRIED_PROFILE,
          content,
          dispatch: null,
        },
      });
      useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
      const full = deferred<ProvidersListResponse>();
      const fresh = deferred<ProvidersListResponse>();
      const firstAsked = Promise.withResolvers<void>();
      let freshAsked = false;
      const prior = codexOnlyAccounts(false, false);
      const replacement = {
        ...prior,
        providers: prior.providers.map((provider) => ({
          ...provider,
          profiles: [{ ...WORK_PROFILE, profileId: "replacement" }],
        })),
      };
      let readAgain = false;
      await installCodexCatalog(
        () => ({
          harnesses: [
            ...CODEX_READY.harnesses,
            harnessRow("traycer", { enabled: true, available: true }),
          ],
        }),
        (params) => {
          if (!("onlyProvider" in params)) return full.promise;
          if (!readAgain) {
            firstAsked.resolve();
            return prior;
          }
          freshAsked = true;
          return change === "remount" ? prior : fresh.promise;
        },
      );
      const queries = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      onTestFinished(() => queries.clear());
      const driver = mountDriverOn(queries);
      await firstAsked.promise;
      expect(read).not.toHaveBeenCalled();
      handOff();
      await waitFor(() =>
        expect(read.mock.results[0]?.value).toBe(held.promise),
      );
      expect(createChatCalls()).toEqual([]);

      expect(usePreparingDeliveries.getState().has(SEND_ID)).toBe(true);
      readAgain = change !== "stable";
      if (answerOrder === "overlapping drivers") {
        mountDriverOn(queries);
      } else if (change === "remount") {
        driver.unmount();
        mountDriverOn(queries);
      } else if (change === "session family") {
        replaceSameUserSessionFamily(
          `next-${chosenSignInForTests().sessionFamily}`,
        );
      } else if (change === "setup admission") {
        const same = setupFor(SANDBOX_HOST)?.report;
        if (!same) throw new Error("Missing setup admission");
        act(() => {
          recordSetupRead([], nextListRead());
          recordSetupRead([same], nextListRead());
        });
      }
      if (readAgain) await waitFor(() => expect(freshAsked).toBe(true));
      if (answerOrder === "before image")
        await act(async () => {
          fresh.resolve(replacement);
          await fresh.promise;
        });
      await act(async () => {
        held.resolve(IMAGE_BYTES);
        await held.promise;
      });
      if (answerOrder === "after image") {
        await waitFor(() =>
          expect(usePreparingDeliveries.getState().has(SEND_ID)).toBe(false),
        );
        expect(createChatCalls()).toEqual([]);
        fresh.resolve(replacement);
      }
      if (answerOrder === "full list answered") {
        await act(async () => {
          full.resolve(prior);
          await full.promise;
        });
      }
      await waitForAccountDelivery();
      expect(usePreparingDeliveries.getState().has(SEND_ID)).toBe(false);
      const profileId =
        change === "stable" || change === "remount" ? "work" : "replacement";
      expect(createChatCalls()).toMatchObject([
        {
          input: {
            settings: { profileId },
            initialMessage: { settings: { profileId } },
          },
        },
      ]);
      if (answerOrder !== "full list answered") full.resolve(prior);
    },
  );

  it("does not claim a message when settings become stale during attachment preparation, and Cancel returns its text", () =>
    heldAttachment("settings"));

  it("does not claim a message with the previous wake’s true guest while the new phase is not ready, and Cancel returns its text", () =>
    heldAttachment("wake"));

  it("returns the message on Cancel when the guest never reports configuration", () =>
    heldAttachment("guest"));
  it("returns the message on Cancel when the guest never reports a phase", () =>
    heldAttachment("phase"));

  async function holdImageRead() {
    const hash = await putAndEnd(
      landingImageStore.startImageWrite(),
      IMAGE_BYTES,
    );
    const content = withImage(hash);
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<Uint8Array<ArrayBuffer> | undefined>();
    const read = vi.spyOn(landingImageStore, "getImageBytes");
    read.mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
    const restoreLocks = installImmediateExclusiveLocks();
    onTestFinished(() => {
      held.resolve(undefined);
      read.mockRestore();
      restoreLocks();
    });
    return { hash, content, started: started.promise, held, read };
  }

  async function heldAttachment(
    change: "settings" | "wake" | "guest" | "phase",
  ) {
    const { hash, content, started, held } = await holdImageRead();
    seed({
      ...SEEDED,
      elapsedSeconds: 90,
      send: { content, dispatch: null },
    });
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await started;
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toBeNull();

    if (change === "settings") {
      mocks.settingsReady = false;
      mocks.settingsStatus = {
        principal: { kind: "personal" },
        items: [{ kind: "variable", status: "pending" }],
      };
      notifyAnswerListeners();
    } else {
      const [awake] = mocks.sandboxes;
      expect(awake).toMatchObject({ phase: "ready", guestConfigured: true });
      const next = { ...awake, lastTransitionAt: Date.now() };
      if (change === "guest") next.guestConfigured = null;
      else next.phase = change === "phase" ? null : "proxy-reachable";
      answerSandboxRows([next], Date.now() + 60_000);
    }
    const cancel = await screen.findByRole("button", {
      name: /Cancel/i,
    });
    await waitFor(() => expect(cancel).not.toHaveProperty("disabled", true));

    await act(async () => {
      held.resolve(IMAGE_BYTES);
      await held.promise;
    });
    await untilLanded(() => mocks.wire.includes(`drafts.putBlob:${hash}`));
    await settleAsyncWork();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toBeNull();
    expect(createChatCalls()).toEqual([]);

    fireEvent.click(cancel);
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const returned =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content;
    expect(returned).toEqual(content);
    if (!returned) throw new Error("the message was not returned");
    expect(composerDisplayPlainText(returned)).toBe("see this");
  }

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
    [
      CHAT_NOT_CHECKED_CODE,
      chatPowersNotice("unchecked", "chat"),
      "Report issue",
    ],
    ["CHAT_BEING_UPDATED", chatPowersNotice("updating", "chat"), null],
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
  it.each(["clone", "message fork"] as const)(
    "keeps draft ownership when a staged sandbox completes a %s",
    async (kind) => {
      const source = { epicId: "epic-1", chatId: "source-chat" };
      writeTransferDraft(source, "a draft for the sandbox");
      const request =
        kind === "clone"
          ? {
              ...FORK_REQUEST,
              carriesComposerDraft: true,
              forkSource: {
                boundary: "latest" as const,
                sourceChatId: source.chatId,
                sourceOwnerUserId: "user-1",
              },
            }
          : FORK_REQUEST;
      seed({ ...SEEDED, send: { request } });
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      await waitForCreateChats(1);
      await waitFor(() => expect(readStagedSandbox(SURFACE)).toBeNull());
      const chatId = createChatCalls()[0]?.input.chatId;
      if (!chatId) throw new Error("expected a created chat");
      const copy = readComposerDraftSnapshot({ epicId: source.epicId, chatId });
      const draft = readComposerDraftSnapshot(source);
      expect(JSON.stringify(draft.content)).toContain(
        "a draft for the sandbox",
      );
      if (kind === "clone") {
        expect(copy.content).toEqual(draft.content);
        expect(copy.browserAnnotations).toEqual(draft.browserAnnotations);
      } else expect(copy.draftId).toBeNull();
    },
  );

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
        "Couldn't confirm the bot was created.",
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
        "Couldn't confirm the bot was created.",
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

  // The host makes a fork a bot, as it does a new chat.
  it("names a fork's create a bot while it is in flight", async () => {
    seed({ ...SEEDED, send: SEND_BY_KIND.fork });
    const create = Promise.withResolvers<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    try {
      await waitForCreateChats(1);
      useStagedSandboxStore.getState().clear(SURFACE);

      const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
      expect(dispatch.textContent).toContain("Creating bot…");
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
      phase: "ready",
    });
    answerSandboxRows([ready], Date.now() + 60_000);
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));

    mount();

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "open-terminal");
    });
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expectPlacedTerminal(sendId, "automatic");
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
      phase: "ready",
    });
    answerSandboxRows([ready], Date.now() + 60_000);
    mocks.listSandboxes.mockResolvedValue(listAnswers([ready]));

    mount();

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "open-terminal");
    });
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expectPlacedTerminal(sendId, "automatic");
  });
});
