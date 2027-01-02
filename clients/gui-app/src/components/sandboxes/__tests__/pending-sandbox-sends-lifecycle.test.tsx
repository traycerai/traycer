import * as annotationImages from "@/lib/composer/annotation-image-atoms";
import { observeSandboxSetup } from "@/lib/host/return-watch";
// Load the shared boundary mocks before importing the components under test.
import {
  RUNNER_HOST,
  toastSpies,
  SANDBOX_HOST,
  TASK_PIN_HOST,
  SANDBOX_ID,
  PERSONAL_ENVIRONMENT_ID,
  SEND_ID,
  SURFACE,
  PANE,
  OCCUPIED_NEW_CHAT_CONTENT,
  mocks,
  environmentListAnswer,
  openedLinks,
  sandboxListState,
  mirrorMountHosts,
  NEW_TARGET,
  RESUME_TARGET,
  answerHost,
  answerSandboxRows,
  answerReadySettings,
  LEGACY_V11_SETTINGS_INPUT,
  LEGACY_APPLIED_STATUS,
  notifyAnswerListeners,
  READY_SETTINGS_STATUS,
  CODEX_DOWNLOADING,
  CODEX_READY,
  CODEX_UNAVAILABLE,
  CODEX_SETUP_FAILED,
  FORK_REQUEST,
  SEND_BY_KIND,
  SEEDED,
  START_TARGET,
  seed,
  mount,
  mountInTileBoundToWithBillingRuntime,
  mountInChat,
  mountInChatWithBillingRuntime,
  waitForCreateChats,
  createChatCalls,
  composerStages,
  expectOnlyTheRecordWritten,
  listAnswers,
  type Deferred,
  deferred,
  resolvePendingCreate,
  installImmediateExclusiveLocks,
  expectSendRecovered,
  userSignedIn,
  settleAsyncWork,
  CREDITS_REFUSED,
  sendOf,
  queueBehindForeignHolder,
  navigateNowhere,
  reloadTaskDrafts,
  sendFromTaskComposer,
  reloadPendingSandboxStores,
  openTask,
} from "./pending-sandbox-send-fixture";

import {
  nextListRead,
  observeHostRegistration,
  readHostRegistrationEpoch,
  recordSetupRead,
  setupFor,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  sandboxListQueryOptions,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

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

import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";

import type {
  SandboxCreateFetchResult,
  SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";

import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  forgetPendingSandboxSendHanded,
  holdPendingSandboxSendOwnership,
  markPendingSandboxSendHanded,
  ownsPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  confirmPendingSandboxSendEpic,
  endPendingSandboxSend,
  handPendingSandboxSend,
  returnPendingSandboxSend,
  resumePendingSandboxMessageReturn,
  returnPendingSandboxSendToSandbox,
  recoverPendingSandboxSendsAfterTaskLoss,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useNewConversationReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { openNewChatDraftRow } from "@/lib/drafts/draft-inventory-actions";

import { useAuthStore } from "@/stores/auth/auth-store";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";
import type { PendingSandboxObservation } from "@/lib/sandboxes/pending-sandbox-observation";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { afterPhoneDraftSave } from "@/lib/persist/phone-draft-commits";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  recordCancelledSandboxSend,
  recordStoppedSandboxSend,
  useStoppedSandboxSendReceiptStore,
  type StoppedSandboxSendReceipt,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";

import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import * as pendingDispatch from "@/lib/sandboxes/pending-sandbox-dispatch";
import { requestPendingDispatchRetry } from "@/lib/sandboxes/pending-stage-storage";
import { toast } from "sonner";

import { PendingSandboxSendsDriver } from "../pending-sandbox-sends-driver";
import {
  PendingSandboxSendStrip,
  SandboxReadyLineForChat,
} from "../pending-sandbox-sends";

import { sandboxReplyProbe } from "@/hooks/sandboxes/__tests__/sandbox-list-reply";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { billingShell } from "@/hooks/sandboxes/__tests__/sandbox-billing-shell";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
  SAYS_OF_BUYING,
} from "../../../../__tests__/buying-cases";
import { stagedRunActive } from "@/lib/sandboxes/staged-sandbox-run";
import { getEpicTerminalDurableCreateJobsSnapshot } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { useSandboxSetupHeld } from "@/hooks/sandboxes/use-sandbox-setup-held";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

afterEach(() => {
  act(() => useSetupAfter.setState(new Map(), true));
  clearSandboxPageRequest();
});

describe("a pending chat create", () => {
  it("keeps the send and its stage until the sandbox accepts the create", async () => {
    seed(SEEDED);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    try {
      await waitForCreateChats(1);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
      ).toBeNull();
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "handoff",
        createdHostId: SANDBOX_HOST,
        createdSandboxId: SANDBOX_ID,
      });
    } finally {
      await resolvePendingCreate(create);
    }
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
      ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("shows only the setup line and the message until the remote sandbox accepts the create, and registers the agent's handoff, with no pending chat title, only once it does", async () => {
    seed(SEEDED);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    let chatId = "";
    try {
      await waitForCreateChats(1);
      chatId = createChatCalls()[0]?.input.chatId ?? "";
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toMatchObject({ status: "sending" });
      });
      expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
      expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
        "fix the login bug",
      );
      expect(screen.queryByTestId("pending-sandbox-dispatch")).toBeNull();
      expect(screen.queryByText("Waiting for the sandbox…")).toBeNull();
      // The agent's tile opens from the handoff; none is registered yet.
      expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
      expect(
        useEpicCanvasStore.getState().pendingChatTitles[chatId],
      ).toBeUndefined();
    } finally {
      await resolvePendingCreate(create);
    }
    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toMatchObject([{ epicId: "epic-1", hostId: SANDBOX_HOST, chatId }]);
    });
  });

  it("does not return a chat while its create is unresolved", async () => {
    seed(SEEDED);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    try {
      await waitForCreateChats(1);
      expect(returnPendingSandboxSend(SEND_ID)).toEqual({
        kind: "dispatching",
      });
      endPendingSandboxSend(SEND_ID);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    } finally {
      await resolvePendingCreate(create);
    }
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
      ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
    ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
  });

  it.each(["absent", "rejected"] as const)(
    "hides withdrawal and stop actions when native locks are %s",
    async (lockState) => {
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Reflect.deleteProperty(navigator, "locks");
      if (lockState === "rejected") {
        Object.defineProperty(navigator, "locks", {
          configurable: true,
          value: {
            request: (
              _name: string,
              _options: LockOptions,
              _callback: () => Promise<void>,
            ) => Promise.reject(new Error("Lock service unavailable.")),
          },
        });
      }
      try {
        seed({ ...SEEDED, elapsedSeconds: 120 });
        answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
        mount();
        await screen.findByTestId("sandbox-setup-line");

        expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
        expect(
          screen.queryByTestId("sandbox-setup-choose-another-host"),
        ).toBeNull();
        expect(returnPendingSandboxSend(SEND_ID)).toEqual({ kind: "none" });
        endPendingSandboxSend(SEND_ID);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toBeDefined();

        act(() => {
          useStagedSandboxStore.getState().report(SURFACE, {
            failure: { kind: "settings", code: "SBX-0520" },
          });
        });
        expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
        expect(
          screen.queryByTestId("sandbox-setup-choose-another-host"),
        ).toBeNull();
        act(() => {
          useStagedSandboxStore.getState().report(SURFACE, { failure: null });
        });

        const create = deferred<CreateChatResponseV12>();
        mocks.createChatDeferred = create.promise;
        try {
          answerHost(SANDBOX_HOST, CODEX_READY);
          await waitForCreateChats(1);
          await waitFor(() => {
            expect(
              usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
            ).toMatchObject({ status: "sending" });
          });
          expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
          expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
          expect(
            screen.queryByTestId("sandbox-setup-choose-another-host"),
          ).toBeNull();
          expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
          expect(returnPendingSandboxSend(SEND_ID)).toEqual({
            kind: "dispatching",
          });
          endPendingSandboxSend(SEND_ID);
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID],
          ).toBeDefined();
        } finally {
          await resolvePendingCreate(create);
        }
        await waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
          ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
        });
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
      } finally {
        if (originalLocks === undefined) {
          Reflect.deleteProperty(navigator, "locks");
        } else {
          Object.defineProperty(navigator, "locks", originalLocks);
        }
      }
    },
  );

  it("takes Cancel away once its task is confirmed, in a window without Web Locks", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Reflect.deleteProperty(navigator, "locks");
    onTestFinished(() => {
      if (originalLocks !== undefined)
        Object.defineProperty(navigator, "locks", originalLocks);
    });
    seed({
      ...SEEDED,
      send: { epicConfirmed: false },
      phase: "creating",
      created: false,
      elapsedSeconds: 120,
    });
    // Handed in here: without an exclusive lock it may be withdrawn only
    // until its task is confirmed.
    markPendingSandboxSendHanded(SEND_ID);
    onTestFinished(() => forgetPendingSandboxSendHanded(SEND_ID));
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "settings", code: "SBX-0520" },
      });
    });
    expect(await screen.findByTestId("sandbox-setup-cancel")).toBeDefined();

    act(() => confirmPendingSandboxSendEpic(SEND_ID));
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.epicConfirmed,
      ).toBe(true);
    });
    await settleAsyncWork();

    expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
  });

  it("does not stop the sandbox or return its message while createChat is unresolved", async () => {
    seed({ ...SEEDED, elapsedSeconds: 120 });
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    try {
      await waitForCreateChats(1);
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
      expect(
        screen.queryByTestId("sandbox-setup-choose-another-host"),
      ).toBeNull();
      expect(returnPendingSandboxSend(SEND_ID)).toEqual({
        kind: "dispatching",
      });
      endPendingSandboxSend(SEND_ID);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    } finally {
      await resolvePendingCreate(create);
    }
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
      ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
    });
    expect(mocks.stopSandbox).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("records an accepted create for its original account after signout without account B UI effects", async () => {
    seed(SEEDED);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    const view = mount();

    try {
      await waitForCreateChats(1);
      act(() => {
        useAuthStore.getState().setSignedOut();
        useStagedSandboxStore.getState().clear(SURFACE);
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-2", userName: "V", email: "v@example.com" },
            { userId: "user-2", username: "V" },
            [],
          );
      });
    } finally {
      await resolvePendingCreate(create);
    }
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      userId: "user-1",
      delivery: { hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID },
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
    view.unmount();
  });

  it("retains a fork after a create refusal for explicit Retry", async () => {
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
    mocks.createChatRefusal = {
      kind: "local-store-unavailable",
      message: "The local store is busy.",
      remedy: "Try again after the other window closes.",
    };
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      request,
      delivery: null,
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      createdHostId: SANDBOX_HOST,
      createdSandboxId: SANDBOX_ID,
    });
    expect(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    ).toBeDefined();
  });

  it.each(["refusal", "rejection"] as const)(
    "keeps a chat after RPC %s and retries with the same create IDs",
    async (outcome) => {
      seed(SEEDED);
      if (outcome === "refusal") {
        mocks.createChatRefusal = {
          kind: "local-store-unavailable",
          message: "The local store is busy.",
          remedy: "Try again after the other window closes.",
        };
      } else {
        mocks.createChatError = new HostRpcError({
          code: "RPC_ERROR",
          message: "Chat create failed.",
          requestId: "request-1",
          method: "epic.createChat",
          fatalDetails: null,
        });
      }
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitForCreateChats(1);
      if (outcome === "refusal") {
        await waitFor(() => {
          expect(readStagedSandbox(SURFACE)?.failure).toEqual({
            kind: "not-sent",
          });
        });
      } else {
        await waitFor(() => {
          expect(
            screen.getByTestId("pending-sandbox-dispatch").textContent,
          ).toContain("Couldn't confirm the bot was created.");
        });
      }
      const firstCalls = createChatCalls();
      if (!Object.hasOwn(firstCalls, 0)) {
        throw new Error("expected a chat create");
      }
      const firstInput = firstCalls[0].input;
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
      ).toBeNull();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.request.kind,
      ).toBe("chat");
      if (outcome === "refusal") {
        expect(
          within(screen.getByTestId("sandbox-refusal-line")).getByRole(
            "button",
            { name: "Retry" },
          ),
        ).toBeDefined();
      } else {
        expect(
          screen.getByTestId("pending-sandbox-dispatch-retry"),
        ).toBeDefined();
      }

      mocks.createChatError = null;
      mocks.createChatRefusal = null;
      if (outcome === "refusal") {
        fireEvent.click(
          within(screen.getByTestId("sandbox-refusal-line")).getByRole(
            "button",
            { name: "Retry" },
          ),
        );
      } else {
        fireEvent.click(screen.getByTestId("pending-sandbox-dispatch-retry"));
      }

      await waitForCreateChats(2);
      const retryCalls = createChatCalls();
      if (!Object.hasOwn(retryCalls, 1))
        throw new Error("expected an explicit retry");
      expect(retryCalls[1].input).toMatchObject({
        chatId: firstInput.chatId,
        initialMessage: {
          messageId: firstInput.initialMessage?.messageId,
          clientActionId: firstInput.initialMessage?.clientActionId,
        },
      });
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
        ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
      });
    },
  );
});

describe("cancelling a refused pending message", () => {
  it.each([false, true])(
    "returns the message with occupied composer=%s and leaves its sandbox alone",
    async (occupied) => {
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        seed(SEEDED);
        answerHost(SANDBOX_HOST, CODEX_UNAVAILABLE);
        if (occupied)
          useNewConversationModalStore
            .getState()
            .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
        mount();
        const line = await screen.findByTestId("sandbox-refusal-line");
        fireEvent.click(
          within(line).getByRole("button", { name: "Cancel the message" }),
        );
        await waitFor(() =>
          expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
        );
        expect(readStagedSandbox(SURFACE)).toBeNull();
        // The sandbox rests after the cancel: the receipt stays the cancel's.
        const resting = sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "suspended",
        });
        answerSandboxRows([resting], Date.now() + 120_000);
        const receipt = occupied
          ? "Your message wasn't sent. It's saved in your drafts."
          : "Your message wasn't sent. It's back in the composer.";
        expect(screen.getByText(receipt)).toBeDefined();
        expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Choose another host" }),
        ).toBeNull();
        if (occupied) {
          expect(
            useNewConversationModalStore.getState().draftPatchesByEpicId[
              "epic-1"
            ],
          ).toMatchObject({ content: OCCUPIED_NEW_CHAT_CONTENT });
          expect(useLandingDraftStore.getState().drafts).toMatchObject([
            {
              content: MESSAGE_CONTENT,
              settings: PICKED_SETTINGS,
              closed: true,
            },
          ]);
          expect(
            useNewConversationModalOpenStore.getState().request,
          ).toBeNull();
          const draft = useLandingDraftStore.getState().drafts[0];
          fireEvent.click(screen.getByRole("button", { name: "Open draft" }));
          expect(useLandingDraftStore.getState().activeDraftId).toBe(draft.id);
        } else {
          expect(
            useNewConversationModalStore.getState().draftPatchesByEpicId[
              "epic-1"
            ],
          ).toMatchObject({
            content: MESSAGE_CONTENT,
            settings: PICKED_SETTINGS,
          });
          expect(
            useNewConversationModalOpenStore.getState().request,
          ).toMatchObject({ epicId: "epic-1", tabId: "tab-1", hostId: null });
          // Still on the resting sandbox: the task draft records it for its
          // composer to stage, so the composer's Send wakes it. Nothing is
          // staged until that composer shows it.
          expect(
            useNewConversationModalStore.getState().draftPatchesByEpicId[
              "epic-1"
            ]?.returnedSandbox,
          ).toMatchObject({
            target: { kind: "existing", sandboxId: SANDBOX_ID, verb: "resume" },
            clientRequestId: null,
          });
          expect(
            readStagedSandbox(newConversationSurfaceKey("epic-1")),
          ).toBeNull();
          expect(
            screen.getByRole("button", { name: "Open draft" }),
          ).toBeDefined();
          answerSandboxRows(
            [
              {
                ...resting,
                state: "awake",
                guestConfigured: true,
                phase: "ready",
              },
            ],
            Date.now() + 120_001,
          );
          expect(screen.getByText(receipt)).toBeDefined();
        }
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        expect(mocks.createSandbox).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
      } finally {
        restoreLocks();
      }
    },
  );
});

describe("cancelling a send whose create was accepted but not answered", () => {
  it("keeps the create's key on the task composer, so its next Send names the same sandbox", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({ ...SEEDED, phase: "creating", created: false });
      const key = readStagedSandbox(SURFACE)?.clientRequestId;
      if (key === null || key === undefined)
        throw new Error("expected the create's key");
      const creation = deferred<SandboxCreateFetchResult>();
      mocks.createSandbox.mockReturnValue(creation.promise);
      mount();
      // The create still unanswered past its wait: the line offers Cancel.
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

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      const taskSurface = newConversationSurfaceKey("epic-1");
      // The task draft records the sandbox and the create's key; nothing is
      // staged until its composer shows it.
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.returnedSandbox,
      ).toMatchObject({ target: NEW_TARGET, clientRequestId: key });
      expect(readStagedSandbox(taskSurface)).toBeNull();
      // A reload before the Send. Reopened from Drafts, the draft brings the
      // sandbox back, key and all.
      await reloadPendingSandboxStores();
      await reloadTaskDrafts();
      expect(readStagedSandbox(taskSurface)).toBeNull();
      mount();
      act(() => {
        openNewChatDraftRow(navigateNowhere, {
          epicId: "epic-1",
          epicTitle: null,
          ownerHostId: "owner-host",
        });
      });
      const reopened = useNewConversationModalOpenStore.getState().request;
      expect(reopened).toMatchObject({ epicId: "epic-1", hostId: null });
      renderHook(() =>
        useNewConversationReturnedSandbox("epic-1", reopened?.hostId ?? null),
      );
      expect(readStagedSandbox(taskSurface)).toMatchObject({
        phase: "staged",
        clientRequestId: key,
        target: NEW_TARGET,
      });

      const createsBeforeSend = mocks.createSandbox.mock.calls.length;
      // The composer's Send hands its stage over, as the modal does.
      act(() => {
        handPendingSandboxSend({
          fromSurfaceKey: taskSurface,
          epicId: "epic-1",
          request: { kind: "chat", parentId: null, placement: null },
          content: MESSAGE_CONTENT,
          text: "fix the login bug",
          settings: PICKED_SETTINGS,
          epicConfirmed: true,
          now: Date.now(),
        });
      });

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).not.toEqual({}),
      );
      const handed = Object.values(
        usePendingSandboxSendStore.getState().sends,
      )[0];
      await waitFor(() =>
        expect(mocks.createSandbox.mock.calls.length).toBeGreaterThan(
          createsBeforeSend,
        ),
      );
      expect(
        mocks.createSandbox.mock.calls
          .slice(createsBeforeSend)
          .map(([request]) => request.clientRequestId),
      ).toEqual([key]);
      expect(
        readStagedSandbox(pendingSendSurfaceKey(handed.id))?.clientRequestId,
      ).toBe(key);
      await act(async () => {
        creation.resolve(CREDITS_REFUSED);
        await creation.promise;
      });
    } finally {
      restoreLocks();
    }
  });
});

describe("cancelling a send whose sandbox was never created, with the same sandbox picked again", () => {
  it("leaves the person's new pick in the task's composer, and saves the message in drafts", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({ ...SEEDED, phase: "creating", created: false });
      const creation = deferred<SandboxCreateFetchResult>();
      mocks.createSandbox.mockReturnValue(creation.promise);
      mount();
      act(() => {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure: { kind: "timed-out", step: "creating" },
        });
      });
      // The person picks a new sandbox with the same name and shape: a new
      // one, which no create has named yet.
      const taskSurface = newConversationSurfaceKey("epic-1");
      act(() => {
        useStagedSandboxStore.getState().stage(taskSurface, NEW_TARGET);
      });
      const cancel = await screen.findByRole("button", {
        name: "Cancel the message",
      });
      await waitFor(() => expect(cancel).not.toHaveProperty("disabled", true));

      fireEvent.click(cancel);

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(readStagedSandbox(taskSurface)).toMatchObject({
        phase: "staged",
        target: NEW_TARGET,
        clientRequestId: null,
      });
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { content: MESSAGE_CONTENT, settings: PICKED_SETTINGS, closed: true },
      ]);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toBeUndefined();
      await act(async () => {
        creation.resolve(CREDITS_REFUSED);
        await creation.promise;
      });
    } finally {
      restoreLocks();
    }
  });
});

describe("a message whose sandbox may still be created, put in a draft", () => {
  it("keeps the create's key on the draft when Cancel finds the task's composer holding another message", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({ ...SEEDED, phase: "creating", created: false });
      const key = readStagedSandbox(SURFACE)?.clientRequestId;
      const creation = deferred<SandboxCreateFetchResult>();
      mocks.createSandbox.mockReturnValue(creation.promise);
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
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
      const before = composerStages();

      fireEvent.click(cancel);

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          content: MESSAGE_CONTENT,
          returnedSandbox: { target: NEW_TARGET, clientRequestId: key },
        },
      ]);
      expectOnlyTheRecordWritten(before);
      await act(async () => {
        creation.resolve(CREDITS_REFUSED);
        await creation.promise;
      });
    } finally {
      restoreLocks();
    }
  });

  it("keeps the sandbox and the create's key on the draft when its task is deleted", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed({ ...SEEDED, phase: "creating", created: false });
      const key = readStagedSandbox(SURFACE)?.clientRequestId;
      const before = composerStages();

      recoverPendingSandboxSendsAfterTaskLoss(["epic-1"], "user-1");

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          content: MESSAGE_CONTENT,
          returnedSandbox: { target: NEW_TARGET, clientRequestId: key },
        },
      ]);
      expectOnlyTheRecordWritten(before);
    } finally {
      restoreLocks();
    }
  });

  it("keeps the awake sandbox on the draft when its task is deleted and the first draft write fails", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    const install = useLandingDraftStore.getState().installLandingDraft;
    let writes = 0;
    useLandingDraftStore.setState({
      installLandingDraft: (draft) => {
        writes += 1;
        if (writes === 1) throw new Error("storage full");
        return install(draft);
      },
    });
    try {
      seed({ ...SEEDED, phase: "creating", created: true });
      const awake = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
        guestConfigured: true,
        phase: "ready",
      });
      mocks.listSandboxes.mockResolvedValue(listAnswers([awake]));
      answerSandboxRows([awake], Date.now() + 60_000);
      mount();
      await screen.findByTestId("pending-sandbox-sends");
      const before = composerStages();

      recoverPendingSandboxSendsAfterTaskLoss(["epic-1"], "user-1");

      await waitFor(() =>
        expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
      );
      expect(writes).toBe(2);
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          content: MESSAGE_CONTENT,
          returnedSandbox: {
            target: {
              kind: "existing",
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
            },
            clientRequestId: null,
          },
        },
      ]);
      expectOnlyTheRecordWritten(before);
    } finally {
      useLandingDraftStore.setState({ installLandingDraft: install });
      restoreLocks();
    }
  });
});

describe("a send that named no model, ready on its sandbox", () => {
  it("reads the host's default model with a live subscription and sends with it, once", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    mocks.modelsByHost.set(SANDBOX_HOST, [
      { slug: "host-default-model" },
      { slug: "another-model" },
    ]);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    const calls = createChatCalls();
    if (!Object.hasOwn(calls, 0)) throw new Error("expected a chat create");
    const call = calls[0];
    expect(call.input.settings?.model).toBe("host-default-model");
    expect(call.input.initialMessage?.settings.model).toBe(
      "host-default-model",
    );
    // Subscribed to the host's cache, but only the kernel's fetch starts a read.
    expect(
      mocks.modelReads.some(
        (read) =>
          read.hostId === SANDBOX_HOST && !read.enabled && read.subscribed,
      ),
    ).toBe(true);
    expect(mocks.modelRefetches).toContain(SANDBOX_HOST);
  });

  it("reaches Not sent with Retry when the destination lists no model at all, instead of waiting forever, and sends with the default once one is listed", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    mocks.modelsByHost.set(SANDBOX_HOST, []);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(createChatCalls()).toEqual([]);
    const retry = within(screen.getByTestId("sandbox-refusal-line")).getByRole(
      "button",
      { name: "Retry" },
    );

    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
    fireEvent.click(retry);

    await waitForCreateChats(1);
    const calls = createChatCalls();
    if (!Object.hasOwn(calls, 0)) throw new Error("expected a chat create");
    expect(calls[0].input.settings?.model).toBe("host-default-model");
    expect(calls[0].input.initialMessage?.settings.model).toBe(
      "host-default-model",
    );
  });

  it("still sends with the cached default model when a refresh of the catalog failed", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "cached-default-model" }]);
    mocks.modelReadErrorHosts.add(SANDBOX_HOST);
    mocks.modelCache.set(SANDBOX_HOST, {
      data: [{ slug: "cached-default-model" }],
      isError: true,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    const calls = createChatCalls();
    if (!Object.hasOwn(calls, 0)) throw new Error("expected a chat create");
    expect(calls[0].input.settings?.model).toBe("cached-default-model");
    expect(calls[0].input.initialMessage?.settings.model).toBe(
      "cached-default-model",
    );
    expect(readStagedSandbox(SURFACE)?.failure ?? null).toBeNull();
  });

  it("reaches Not sent with Retry when the first catalog read failed and there is no cached model", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    mocks.modelReadErrorHosts.add(SANDBOX_HOST);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(createChatCalls()).toEqual([]);
    expect(
      within(screen.getByTestId("sandbox-refusal-line")).getByRole("button", {
        name: "Retry",
      }),
    ).toBeDefined();
  });

  it("refetches the catalog on Retry after the first read failed, and sends with the default it then lists", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    mocks.modelReadErrorHosts.add(SANDBOX_HOST);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toEqual({ kind: "not-sent" });
    });
    expect(createChatCalls()).toEqual([]);
    const retry = within(screen.getByTestId("sandbox-refusal-line")).getByRole(
      "button",
      { name: "Retry" },
    );

    mocks.modelReadErrorHosts.delete(SANDBOX_HOST);
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
    fireEvent.click(retry);

    await waitForCreateChats(1);
    expect(mocks.modelRefetches).toContain(SANDBOX_HOST);
    expect(createChatCalls()[0]?.input.settings?.model).toBe(
      "host-default-model",
    );
  });

  it.each([
    ["no-provider", CODEX_UNAVAILABLE, { kind: "no-provider" }],
    ["agent-setup-failed", CODEX_SETUP_FAILED, { kind: "agent-setup-failed" }],
  ] as const)(
    "says the %s remedy and keeps polling the agent while the model read has failed",
    async (_label, answers, failure) => {
      seed({
        ...SEEDED,
        send: { settings: { ...PICKED_SETTINGS, model: "" } },
      });
      mocks.modelReadErrorHosts.add(SANDBOX_HOST);
      // The model read failed before the agent was ready to be asked.
      mocks.modelCache.set(SANDBOX_HOST, { data: undefined, isError: true });
      answerHost(SANDBOX_HOST, answers);
      mount();

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject(failure);
      });
      expect(createChatCalls()).toEqual([]);
      const polled = mocks.harnessRefetches;
      await waitFor(
        () => {
          expect(mocks.harnessRefetches).toBeGreaterThan(polled);
        },
        { timeout: 5_000 },
      );
    },
  );

  it.each([
    ["a failed read", { data: undefined, isError: true }],
    ["an empty catalog", { data: [], isError: false }],
  ] as const)(
    "reads the catalog afresh once for a new send when an earlier send left %s cached, before it can reach Not sent",
    async (_label, cached) => {
      seed({
        ...SEEDED,
        send: { settings: { ...PICKED_SETTINGS, model: "" } },
      });
      mocks.modelCache.set(SANDBOX_HOST, cached);
      mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitForCreateChats(1);
      expect(mocks.modelRefetches).toEqual([SANDBOX_HOST]);
      expect(createChatCalls()[0]?.input.settings?.model).toBe(
        "host-default-model",
      );
      expect(readStagedSandbox(SURFACE)?.failure ?? null).toBeNull();
    },
  );

  it("refetches the catalog on Retry from a latched Not sent even when the sandbox row is not known, and dispatches only once a fresh row says awake", async () => {
    seed({
      ...SEEDED,
      send: { settings: { ...PICKED_SETTINGS, model: "" } },
    });
    // A list read before this page mounted: the row's freshness is unknown.
    mocks.listReadAt = 1;
    mocks.modelCache.set(SANDBOX_HOST, { data: undefined, isError: true });
    mocks.modelReadErrorHosts.add(SANDBOX_HOST);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "not-sent" },
      });
    });
    const retry = within(
      await screen.findByTestId("sandbox-refusal-line"),
    ).getByRole("button", { name: "Retry" });
    const before = mocks.modelRefetches.length;
    mocks.modelReadErrorHosts.delete(SANDBOX_HOST);
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);

    fireEvent.click(retry);

    await waitFor(() => {
      expect(mocks.modelRefetches.length).toBeGreaterThan(before);
    });
    expect(createChatCalls()).toEqual([]);

    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
        }),
      ],
      Date.now() + 60_000,
    );
    await waitForCreateChats(1);
    expect(createChatCalls()[0]?.input.settings?.model).toBe(
      "host-default-model",
    );
  });

  describe("a Retry chosen in a window that does not own the send", () => {
    function latchNotSent(): void {
      seed({
        ...SEEDED,
        send: { settings: { ...PICKED_SETTINGS, model: "" } },
      });
      mocks.modelCache.set(SANDBOX_HOST, { data: undefined, isError: true });
      mocks.modelReadErrorHosts.add(SANDBOX_HOST);
      answerHost(SANDBOX_HOST, CODEX_READY);
    }

    it("persists a request on the stage and touches nothing, then the owner consumes it as one Retry that refetches and delivers", async () => {
      latchNotSent();
      const restoreQueued = queueBehindForeignHolder();
      try {
        const view = mount();
        await screen.findByTestId("sandbox-setup-line");
        act(() => {
          useStagedSandboxStore.getState().report(SURFACE, {
            failure: { kind: "not-sent" },
          });
        });
        const retry = within(
          await screen.findByTestId("sandbox-refusal-line"),
        ).getByRole("button", { name: "Retry" });
        expect(ownsPendingSandboxSend(SEND_ID)).toBe(false);
        const before = mocks.modelRefetches.length;

        fireEvent.click(retry);

        await waitFor(() => {
          expect(readStagedSandbox(SURFACE)?.retryRequest).toMatchObject({
            userId: "user-1",
            action: "send-again",
          });
        });
        expect(mocks.modelRefetches.length).toBe(before);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
        expect(mocks.createSandbox).not.toHaveBeenCalled();
        view.unmount();
      } finally {
        restoreQueued();
      }

      // A window that owns the send takes the request up as one Retry.
      const requestId = readStagedSandbox(SURFACE)?.retryRequest?.id;
      const handled: Array<string | undefined> = [];
      const unsubscribe = useStagedSandboxStore.subscribe((state) => {
        handled.push(state.bySurface[SURFACE]?.retryHandledId);
      });
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        mocks.modelReadErrorHosts.delete(SANDBOX_HOST);
        mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
        const before = mocks.modelRefetches.length;
        await reloadPendingSandboxStores();
        mount();

        await waitForCreateChats(1);
        expect(mocks.modelRefetches.length - before).toBe(1);
        expect(createChatCalls()[0]?.input.settings?.model).toBe(
          "host-default-model",
        );
        expect(requestId).toBeDefined();
        expect(handled).toContain(requestId);
      } finally {
        unsubscribe();
        restoreLocks();
      }
    });

    it("takes a request stored without an action as a send-again Retry", async () => {
      latchNotSent();
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "not-sent" },
      });
      const requestId = await useStagedSandboxStore
        .getState()
        .requestRetry(SURFACE, "user-1", "send-again");
      const registerKey = recordMapStorageKey(
        persistKey(STORE_KEYS.stagedSandboxSend),
        `retry-request:${SURFACE}`,
      );
      const stored: unknown = JSON.parse(
        localStorage.getItem(registerKey) ?? "",
      );
      if (typeof stored !== "object" || stored === null)
        throw new Error("the request was not stored");
      const { action: _action, ...legacy } = { action: undefined, ...stored };
      localStorage.setItem(registerKey, JSON.stringify(legacy));

      const handled: Array<string | undefined> = [];
      const unsubscribe = useStagedSandboxStore.subscribe((state) => {
        handled.push(state.bySurface[SURFACE]?.retryHandledId);
      });
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        mocks.modelReadErrorHosts.delete(SANDBOX_HOST);
        mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
        const before = mocks.modelRefetches.length;
        await reloadPendingSandboxStores();
        expect(readStagedSandbox(SURFACE)?.retryRequest?.id).toBe(requestId);
        mount();

        await waitForCreateChats(1);
        expect(mocks.modelRefetches.length - before).toBe(1);
        expect(handled).toContain(requestId);
      } finally {
        unsubscribe();
        restoreLocks();
      }
    });

    it("records no request when the window's account is not the send's", async () => {
      latchNotSent();
      useAuthStore.getState().setSignedOut();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "V" },
          [],
        );

      const foreign = await useStagedSandboxStore
        .getState()
        .requestRetry(SURFACE, "user-2", "send-again");
      const claimed = await useStagedSandboxStore
        .getState()
        .requestRetry(SURFACE, "user-1", "send-again");

      expect(foreign).toBeNull();
      expect(claimed).toBeNull();
      expect(readStagedSandbox(SURFACE)?.retryRequest).toBeUndefined();
    });
  });

  it("reads no model and sends the saved one when the send named its model", async () => {
    seed(SEEDED);
    mocks.modelsByHost.set(SANDBOX_HOST, [{ slug: "host-default-model" }]);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    expect(createChatCalls()[0]?.input.settings?.model).toBe(
      PICKED_SETTINGS.model,
    );
    expect(mocks.modelReads.every((read) => read.hostId === null)).toBe(true);
  });
});

function setupAnswers() {
  const client = new QueryClient();
  return async (row: SandboxSummary, time: number) => {
    const response = { sandboxes: [row] };
    await client.fetchQuery(
      sandboxListQueryOptions(
        {
          listSandboxes: () =>
            Promise.resolve({ kind: "ok" as const, response }),
        },
        useAuthStore.getState().contextMetadata?.userId ?? null,
        true,
      ),
    );
    mocks.setupAnswer = response;
    answerSandboxRows(response.sandboxes, time);
    await settleAsyncWork();
  };
}

describe("a send whose created sandbox stalled on settings, on a host with only the guest-only repair", () => {
  const FRESH = Date.now() + 60_000;
  const ENVIRONMENT_FAILED = {
    principal: { kind: "personal" },
    items: [{ kind: "variable", status: "failed" }],
  } as const;

  it.each([
    ["offline evidence", "creating"],
    ["cold return", "handoff"],
  ] as const)(
    "%s restores Retry applying on a current failed receipt in %s",
    async (_scenario, phase) => {
      seed({
        ...SEEDED,
        send: SEND_BY_KIND.chat,
        phase,
        created: true,
      });
      if (phase === "creating")
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { failure: { kind: "settings", code: "SBX-0520" } });
      const failed = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
        guestConfigured: false,
      });
      mocks.listSandboxes.mockResolvedValue(listAnswers([failed]));
      answerSandboxRows([failed], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      observeSandboxSetup([offlineSandboxHost(SANDBOX_HOST)], new Set());
      mount();
      await screen.findByTestId("pending-sandbox-sends");
      await settleAsyncWork();
      expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
      if (phase === "handoff")
        expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
      act(() =>
        observeSandboxSetup([sandboxHostEntry(SANDBOX_HOST, null)], new Set()),
      );
      mocks.settingsStatus = ENVIRONMENT_FAILED;
      mocks.settingsReady = false;
      const answer = setupAnswers();
      await answer(
        { ...failed, guestConfigured: true, phase: "ready" },
        FRESH + 1,
      );
      expect(
        screen.queryByTestId("sandbox-setup-retry-applying"),
        "current receipt lost remedy",
      ).not.toBeNull();
      expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
        kind: "settings",
        steps: { notApplied: ["Variables"] },
      });
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
    },
  );

  it("records no settings failure read just before a re-admission onto the new admission", async () => {
    seed({
      ...SEEDED,
      send: SEND_BY_KIND.chat,
      phase: "handoff",
      created: true,
    });
    const row = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerSandboxRows([row], FRESH);
    // The agent is still downloading, so the send waits on its row throughout.
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("pending-sandbox-sends");
    await settleAsyncWork();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();

    // This render reads a failed receipt. Before its effect runs, a list read
    // re-admits the row and the new admission's settings are applied.
    mocks.settingsStatus = ENVIRONMENT_FAILED;
    mocks.settingsReady = false;
    mocks.afterSettingsRender = () => {
      recordSetupRead([{ ...row, phase: "starting" }], nextListRead());
      recordSetupRead([row], nextListRead());
      mocks.settingsStatus = READY_SETTINGS_STATUS;
      mocks.settingsReady = true;
    };
    notifyAnswerListeners();
    await settleAsyncWork();

    expect(
      readStagedSandbox(SURFACE)?.failure,
      "the earlier admission's failure was recorded on the new one",
    ).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
  });

  it("does not record a failed settings receipt from the prior registration while the next read is pending", async () => {
    seed({
      ...SEEDED,
      send: SEND_BY_KIND.chat,
      phase: "handoff",
      created: true,
    });
    const entryA = sandboxHostEntry(SANDBOX_HOST, null);
    const entryB = {
      ...entryA,
      websocketUrl: "wss://relay-b.invalid/attach",
    };
    mocks.findById.mockReturnValue(entryA);
    const row = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerSandboxRows([row], FRESH);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("pending-sandbox-sends");
    await settleAsyncWork();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();

    mocks.settingsStatus = ENVIRONMENT_FAILED;
    mocks.settingsReady = false;
    mocks.afterSettingsRender = () => {
      mocks.findById.mockReturnValue(entryB);
      mocks.settingsStatus = undefined;
      mocks.settingsReady = false;
    };
    notifyAnswerListeners();
    await settleAsyncWork();

    expect(
      readStagedSandbox(SURFACE)?.failure,
      "the prior registration's failed receipt was attached while the new read was pending",
    ).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
  });

  async function mountStalled(
    guestConfigured: boolean | null,
    environmentFailed: boolean,
  ): Promise<SandboxSummary> {
    mocks.retrySupported = false;
    mocks.legacySupported = true;
    mocks.settingsStatus = environmentFailed
      ? ENVIRONMENT_FAILED
      : READY_SETTINGS_STATUS;
    mocks.settingsReady = !environmentFailed;
    seed({
      ...SEEDED,
      send: SEND_BY_KIND.chat,
      phase: "creating",
      created: true,
    });
    const stalled = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      failureCode: null,
      guestConfigured,
      phase: "ready",
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([stalled]));
    answerSandboxRows([stalled], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("pending-sandbox-sends");
    // A settings-only failure is not read off the row, so the stage reports it
    // as the setup line does once the environment says it did not apply.
    if (environmentFailed) {
      act(() => {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure: { kind: "settings", code: "SBX-0520" },
        });
      });
    }
    return stalled;
  }

  it("shows the staged settings reference when the sandbox summary has no failure code", async () => {
    const summary = await mountStalled(true, true);
    expect(summary.failureCode).toBeNull();

    const line = screen.getByTestId("sandbox-setup-line");
    expect(
      within(line).getByTestId("sandbox-setup-line-toggle").textContent,
    ).toContain("SBX-0520");
  });

  it("offers Repair setup, not Retry applying, for a guest that really failed, and runs only the guest repair", async () => {
    await mountStalled(false, true);

    const strip = screen.getByTestId("pending-sandbox-sends");
    const repairSetup = within(strip).getByRole("button", {
      name: /repair setup/i,
    });
    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
    fireEvent.click(repairSetup);

    expect(mocks.legacyMutate).toHaveBeenCalledTimes(1);
    expect(mocks.repairFinishers).toHaveLength(0);
    expect(createChatCalls()).toEqual([]);
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
  });

  it.each([
    ["a configured guest", true],
    ["an unknown guest", null],
  ])(
    "offers neither remedy when only the environment failed on %s",
    async (_name, guestConfigured) => {
      await mountStalled(guestConfigured, true);

      const strip = screen.getByTestId("pending-sandbox-sends");
      if (guestConfigured === null) {
        await settleAsyncWork();
        expect(strip.textContent).not.toMatch(/didn't apply/i);
        expect(createChatCalls()).toEqual([]);
      } else {
        await waitFor(() => {
          expect(strip.textContent).toMatch(
            /didn't apply|waits until they apply/i,
          );
        });
      }
      expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
      expect(
        within(strip).queryByRole("button", { name: /repair setup/i }),
      ).toBeNull();
    },
  );
});

describe("a send whose sandbox left awake on its own after the create timed out", () => {
  const FRESH = Date.now() + 60_000;
  let restoreLocks: () => void = () => undefined;
  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(() => {
    restoreLocks();
  });

  function rowIn(state: SandboxSummary["state"]): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      guestConfigured: true,
      phase: "ready",
    });
  }

  async function mountTimedOut(): Promise<void> {
    seed({
      ...SEEDED,
      send: SEND_BY_KIND.chat,
      phase: "creating",
      created: true,
    });
    // Latched before the first render: the held send stops the run, so the
    // stage cannot hand off and deliver while the case is still arranging.
    useStagedSandboxStore.getState().report(SURFACE, {
      step: "applying",
      stepAt: Date.now(),
      failure: { kind: "timed-out", step: "applying" },
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    await settleAsyncWork();
    expect(document.body.textContent).toContain("you pay while it is awake");
  }

  const taskDraftKey = recordMapStorageKey(
    recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, "user-1"),
    JSON.stringify(["draftPatchesByEpicId", "@user-1/epic-1"]),
  );
  const pendingKey = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    SEND_ID,
  );

  async function suspendWithBlockedSave(mode: "hold" | "deny") {
    openTask(true, ["chat-1"]);
    await mountTimedOut();
    const locks = installFakeWebLocks();
    const restoreOuter = restoreLocks;
    restoreLocks = () => {
      locks.restore();
      restoreOuter();
    };
    const release =
      mode === "hold" ? locks.holdGrants() : locks.refuseRequests();
    onTestFinished(release);
    const writes: StoppedSandboxSendReceipt[] = [];
    onTestFinished(
      useStoppedSandboxSendReceiptStore.subscribe((next, prior) => {
        const receipt = next.receipts[SEND_ID];
        if (
          Object.hasOwn(next.receipts, SEND_ID) &&
          receipt !== prior.receipts[SEND_ID]
        )
          writes.push(receipt);
      }),
    );
    answerSandboxRows([rowIn("suspended")], FRESH + 1);
    const draft =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    if (!draft?.draftId) throw new Error("Expected the returned task draft");
    expect(draft.content).toEqual(MESSAGE_CONTENT);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.returnRequested,
    ).toMatchObject({ saveInDrafts: false });
    expect(localStorage.getItem(taskDraftKey)).toBeNull();
    return {
      release,
      writes,
      draft,
      draftId: draft.draftId,
      attempt: resumePendingSandboxMessageReturn(SEND_ID),
    };
  }

  it("keeps Open draft off a sibling's message when the suspended return is a conflict", async () => {
    const { release, writes, draft, draftId, attempt } =
      await suspendWithBlockedSave("hold");
    const sibling = {
      ...draft,
      draftId: "sibling",
      content: OCCUPIED_NEW_CHAT_CONTENT,
      generation: draft.generation + 1,
      revision: draft.revision + 1,
      returnedSandbox: undefined,
    };
    const raw = JSON.stringify({
      state: { draftPatchesByEpicId: { "@user-1/epic-1": sibling } },
    });
    localStorage.setItem(taskDraftKey, raw);
    await act(async () => {
      release();
      await attempt;
    });
    expect(localStorage.getItem(pendingKey)).toBe("null");
    expect(localStorage.getItem(taskDraftKey)).toBe(raw);
    const modal = useNewConversationModalStore;
    expect(modal.getState().draftPatchesByEpicId["epic-1"]?.draftId).toBe(
      "sibling",
    );
    expect(writes).toEqual([]);
    expect(screen.queryByRole("button", { name: "Open draft" })).toBeNull();
    await act(async () => {
      modal.getState().clearDraft("epic-1", null);
      await requireAccountStorageLock(() => undefined);
    });
    expect(modal.getState().draftPatchesByEpicId["epic-1"]).toMatchObject({
      draftId,
      content: MESSAGE_CONTENT,
      returnedSandbox: { target: { sandboxId: SANDBOX_ID } },
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(createChatCalls()).toEqual([]);
  });

  async function refusedSuspension() {
    const warning = vi.spyOn(toast, "error");
    onTestFinished(() => {
      warning.mockRestore();
    });
    const { release, writes, draftId, attempt } =
      await suspendWithBlockedSave("deny");
    await act(async () => {
      expect(await attempt).toEqual({ kind: "none" });
    });
    const notice = warning.mock.calls.find(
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
    const clickRetry = () => {
      Reflect.apply(action.onClick, action, [
        new MouseEvent("click", { cancelable: true }),
      ]);
    };
    expect(writes).toEqual([]);
    expect(localStorage.getItem(pendingKey)).toContain("returnRequested");
    return { release, writes, draftId, clickRetry };
  }

  it.each(["original", "rehydrated"] as const)(
    "records the suspended task once after draft save Retry with the %s pending send",
    async (mode) => {
      const { release, writes, draftId, clickRetry } =
        await refusedSuspension();
      if (mode === "rehydrated") {
        const source = usePendingSandboxSendStore.getState().sends[SEND_ID];
        await act(async () => {
          await usePendingSandboxSendStore.persist.rehydrate();
        });
        const decoded = usePendingSandboxSendStore.getState().sends[SEND_ID];
        expect(decoded).not.toBe(source);
        expect(decoded.returnRequested).toEqual(source.returnRequested);
      }
      const saved = Promise.withResolvers<void>();
      afterPhoneDraftSave(draftId, saved.resolve);
      release();
      await act(async () => {
        clickRetry();
        clickRetry();
        await saved.promise;
      });
      expect(localStorage.getItem(taskDraftKey)).toContain(draftId);
      expect(localStorage.getItem(pendingKey)).toBe("null");
      expect(writes).toMatchObject([
        { id: SEND_ID, kind: "rested", returned: { kind: "task", draftId } },
      ]);
      const line = screen.getByTestId("sandbox-stopped-line");
      expect(line.textContent).toContain("build-box is suspended");
      fireEvent.click(within(line).getByRole("button", { name: "Open draft" }));
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        { epicId: "epic-1", tabId: "tab-1" },
      );
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toMatchObject({ draftId, content: MESSAGE_CONTENT });
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
    },
  );

  it("retires the suspended task and records it once when draft save Retry follows the release of every holder", async () => {
    const { release, writes, draftId, clickRetry } = await refusedSuspension();
    // Nothing is mounted or holding the send when the save finally lands.
    cleanup();
    await waitFor(() => expect(ownsPendingSandboxSend(SEND_ID)).toBe(false));
    const saved = Promise.withResolvers<void>();
    afterPhoneDraftSave(draftId, saved.resolve);
    release();
    await act(async () => {
      clickRetry();
      await saved.promise;
    });
    await waitFor(() =>
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeUndefined(),
    );
    expect(localStorage.getItem(taskDraftKey)).toContain(draftId);
    expect(localStorage.getItem(pendingKey)).toBe("null");
    expect(writes).toMatchObject([
      { id: SEND_ID, kind: "rested", returned: { kind: "task", draftId } },
    ]);
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
  });

  it("discards the old receipt callback when the owner signs out before Retry", async () => {
    const { release, writes, clickRetry, draftId } = await refusedSuspension();
    const hold = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(hold.release);
    expect(await hold.ready).toBe(true);
    const original = usePendingSandboxSendStore.getState().sends[SEND_ID];
    cleanup();
    act(() => {
      useAuthStore.getState().setSignedOut();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "Other", email: "other@example.test" },
          { userId: "user-2", username: "Other" },
          [],
        );
    });
    release();
    await act(async () => {
      clickRetry();
      await requireAccountStorageLock(() => undefined);
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
    expect(localStorage.getItem(pendingKey)).toContain("returnRequested");
    act(() => userSignedIn());
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBe(original);
    await resumePendingSandboxMessageReturn(SEND_ID);
    expect(localStorage.getItem(taskDraftKey)).toContain(draftId);
    expect(localStorage.getItem(pendingKey)).toBe("null");
    expect(writes).toEqual([]);
    expect(createChatCalls()).toEqual([]);
  });

  it("rechecks the task draft when Open draft dismisses the receipt", async () => {
    openTask(true, ["chat-1"]);
    await mountTimedOut();
    answerSandboxRows([rowIn("suspended")], FRESH + 1);
    const line = await screen.findByTestId("sandbox-stopped-line");
    const modal = useNewConversationModalStore;
    const previous = modal.getState().draftPatchesByEpicId["epic-1"]?.draftId;
    onTestFinished(
      useStoppedSandboxSendReceiptStore.subscribe((next, prior) => {
        if (
          Object.hasOwn(prior.receipts, SEND_ID) &&
          !Object.hasOwn(next.receipts, SEND_ID)
        ) {
          modal.getState().clearDraft("epic-1", null);
          modal.getState().setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
        }
      }),
    );
    fireEvent.click(within(line).getByRole("button", { name: "Open draft" }));
    const current = modal.getState().draftPatchesByEpicId["epic-1"];
    expect(current?.content).toEqual(OCCUPIED_NEW_CHAT_CONTENT);
    expect(current?.draftId).not.toBe(previous);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("ends the create line, gives the message back on that sandbox and says it is suspended", async () => {
    await mountTimedOut();

    answerSandboxRows([rowIn("suspended")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "you pay while it is awake",
    );
    expect(document.body.textContent).not.toContain("taking longer");
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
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
    expect(line.textContent).not.toContain("wasn't sent");
  });

  it("ends the create line and says the failed sandbox's line, with the message back and no sandbox kept", async () => {
    await mountTimedOut();

    answerSandboxRows([rowIn("failed")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: MESSAGE_CONTENT, closed: true, returnedSandbox: null },
    ]);
    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain("Couldn't start build-box");
    expect(line.textContent).not.toContain("nothing was charged");
    expect(line.textContent).not.toContain("wasn't sent");
    // The line's own remedies mount under the sandbox's host, never crashing
    // on the strip's missing tab provider.
    expect(within(line).getByTestId("sandbox-row-retry")).toBeDefined();
    expect(within(line).getByRole("button", { name: "Details" })).toBeDefined();
    fireEvent.click(
      within(line).getByRole("button", { name: "Destroy build-box" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Destroy build-box?",
    });
    expect(
      within(dialog).getByTestId("confirm-action").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("draws the failed line in a tile bound elsewhere without opening a draft mirror for the sandbox's host", async () => {
    const TILE_HOST = "tile-host";
    // Another person's send is not drawn, so the runtime signs in as the fixture user.
    useAuthStore.getState().setSignedIn(
      {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        userName: "U",
        email: "u@example.com",
      },
      { userId: AUTHENTICATED_USER_FIXTURE_ID, username: "U" },
      [],
    );
    seed({
      ...SEEDED,
      send: { ...SEND_BY_KIND.chat, userId: AUTHENTICATED_USER_FIXTURE_ID },
      phase: "creating",
      created: true,
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      step: "applying",
      stepAt: Date.now(),
      failure: { kind: "timed-out", step: "applying" },
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mirrorMountHosts.length = 0;
    mountInTileBoundToWithBillingRuntime(TILE_HOST);
    await screen.findByTestId("sandbox-setup-line");

    answerSandboxRows([rowIn("failed")], FRESH + 1);

    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain("Couldn't start build-box");
    expect(within(line).getByTestId("sandbox-row-retry")).toBeDefined();
    // No mirror of this tile's drafts was mounted for the sandbox's host.
    expect(mirrorMountHosts).not.toContain(SANDBOX_HOST);
  });

  it("says a stopped sandbox's draft line in the stopped form when the composer is occupied", async () => {
    useNewConversationModalStore
      .getState()
      .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
    await mountTimedOut();

    answerSandboxRows([rowIn("stopped")], FRESH + 1);

    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain(
      "build-box is stopped. Your message wasn't sent. It's saved in your drafts.",
    );
    expect(line.textContent).not.toContain("is suspended");
    expect(line.textContent).not.toContain("Stopped build-box.");
    expect(
      within(line).getByRole("button", { name: "Open draft" }),
    ).toBeDefined();
  });

  it("falls back to the receipt's sentence when the sandbox is absent from the list and the task names no end", async () => {
    await mountTimedOut();

    answerSandboxRows([], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain(
      "Your message wasn't sent. It's saved in your drafts.",
    );
    expect(line.textContent).not.toContain("this chat stays readable");
  });

  it("falls back to the receipt's sentence when the task names the sandbox but the list lacks its row", async () => {
    mocks.taskHosts = [
      {
        hostId: SANDBOX_HOST,
        label: "build-box",
        principal: { kind: "user", id: "user-1" },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ];
    onTestFinished(() => {
      mocks.taskHosts = [];
    });
    await mountTimedOut();

    answerSandboxRows([], FRESH + 1);

    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain(
      "Your message wasn't sent. It's saved in your drafts.",
    );
    expect(line.textContent).not.toContain("build-box");
  });

  it("drops the footer once the sandbox is awake again", async () => {
    await mountTimedOut();
    answerSandboxRows([rowIn("suspended")], FRESH + 1);
    await screen.findByTestId("sandbox-stopped-line");

    answerSandboxRows([rowIn("awake")], FRESH + 2);

    await waitFor(() => {
      expect(screen.queryByTestId("sandbox-stopped-line")).toBeNull();
    });
  });
});

describe("a rested send this window cannot give back", () => {
  const FRESH = Date.now() + 60_000;

  function rowIn(state: SandboxSummary["state"]): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      guestConfigured: true,
      phase: "ready",
    });
  }

  it.each([
    ["a recorded rest at booting", "booting", { kind: "rested" }],
    [
      "a timed-out wait at applying",
      "applying",
      { kind: "timed-out", step: "applying" },
    ],
  ] as const)(
    "keeps the send and says it is pending, with a Retry that wakes the sandbox once, under %s",
    async (_label, step, failure) => {
      // No Web Locks here: this window owns the send but is not exclusive.
      expect(navigator.locks).toBeUndefined();
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: { kind: "chat", parentId: null, placement: null } },
        phase: "creating",
        created: true,
      });
      useStagedSandboxStore
        .getState()
        .report(SURFACE, { step, stepAt: Date.now(), failure });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("suspended")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      mocks.wake.mockResolvedValue({ kind: "awake" });
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const held = await screen.findByTestId("sandbox-rested-held-line");
      expect(held.textContent).toContain("Your message is still pending.");
      expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
      expect(document.body.textContent).not.toContain(
        "you pay while it is awake",
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(mocks.wake).not.toHaveBeenCalled();

      fireEvent.click(within(held).getByTestId("sandbox-rested-held-retry"));

      await waitFor(() => {
        expect(mocks.wake).toHaveBeenCalledTimes(1);
      });
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
    },
  );

  it.each([
    ["a handed-off send", { phase: "handoff", step: null }],
    ["a creating send at applying", { phase: "creating", step: "applying" }],
  ] as const)(
    "projects %s with no failure as a stopped stage, so the held line's Retry wakes the sandbox once",
    async (_label, at) => {
      expect(navigator.locks).toBeUndefined();
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: { kind: "chat", parentId: null, placement: null } },
        phase: at.phase,
        created: true,
      });
      if (at.step !== null) {
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { step: at.step, stepAt: Date.now() });
      }
      expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("suspended")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
      mocks.wake.mockResolvedValue({ kind: "awake" });
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const held = await screen.findByTestId("sandbox-rested-held-line");
      expect(held.textContent).toContain("Your message is still pending.");
      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)).toMatchObject({
          phase: "creating",
          failure: { kind: "rested" },
        });
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(mocks.wake).not.toHaveBeenCalled();

      fireEvent.click(within(held).getByTestId("sandbox-rested-held-retry"));

      await waitFor(() => {
        expect(mocks.wake).toHaveBeenCalledTimes(1);
      });
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
    },
  );

  it("holds a message for an awake sandbox with no client yet, then sends it once the client is there", async () => {
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: { kind: "chat", parentId: null, placement: null } },
    });
    mocks.nullClientHosts.add(SANDBOX_HOST);
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("awake")];
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await settleAsyncWork();

    expect(createChatCalls()).toEqual([]);
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();

    mocks.nullClientHosts.clear();
    answerSandboxRows([rowIn("awake")], FRESH + 1);

    await waitForCreateChats(1);
    expect(createChatCalls()[0]?.clientHostId).toBe(SANDBOX_HOST);
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("offers a pending terminal send's Retry alone, with no pending message to name", async () => {
    expect(navigator.locks).toBeUndefined();
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: { kind: "terminal" }, text: "" },
      phase: "creating",
      created: true,
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      step: "booting",
      stepAt: Date.now(),
      failure: { kind: "rested" },
    });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("suspended")];
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    mocks.wake.mockResolvedValue({ kind: "awake" });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const held = await screen.findByTestId("sandbox-rested-held-line");
    expect(held.textContent).not.toContain("Your message is still pending.");
    expect(
      within(held)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Retry"]);
  });

  it("replaces a handed-off send's not-sent failure with the rested stage, so one Retry wakes the sandbox", async () => {
    expect(navigator.locks).toBeUndefined();
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      send: { request: { kind: "chat", parentId: null, placement: null } },
      phase: "handoff",
      created: true,
    });
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { failure: { kind: "not-sent" } });
    mocks.listReadAt = FRESH;
    mocks.sandboxes = [rowIn("suspended")];
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    mocks.wake.mockResolvedValue({ kind: "awake" });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const held = await screen.findByTestId("sandbox-rested-held-line");
    expect(held.textContent).toContain("Your message is still pending.");
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "creating",
      failure: { kind: "rested" },
    });
    expect(document.body.textContent).not.toContain("nothing was sent");
    expect(mocks.wake).not.toHaveBeenCalled();

    fireEvent.click(within(held).getByTestId("sandbox-rested-held-retry"));

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledTimes(1);
    });
    expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
  });
});

describe("a send held on settings that didn't apply, once its sandbox leaves awake", () => {
  const FRESH = Date.now() + 60_000;
  let restoreLocks: () => void = () => undefined;
  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(() => {
    restoreLocks();
  });

  function rowIn(state: SandboxSummary["state"]): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      ...(state === "awake"
        ? { guestConfigured: true, phase: "ready" as const }
        : {}),
    });
  }

  async function mountHeld(): Promise<void> {
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    mocks.settingsReady = false;
    seed({
      ...SEEDED,
      send: SEND_BY_KIND.chat,
      phase: "creating",
      created: true,
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("awake")]));
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await settleAsyncWork();
    await screen.findByTestId("pending-sandbox-sends");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "settings", code: "SBX-0520" },
      });
    });
    await screen.findByTestId("sandbox-setup-retry-applying");
    expect(screen.getByTestId("sandbox-setup-line").textContent).toMatch(
      /is awake, but .*'s settings didn't apply/,
    );
  }

  it("gives the message back once the sandbox suspends, so the chat shows its resting footer, and never wakes it", async () => {
    await mountHeld();

    answerSandboxRows([rowIn("suspended")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(screen.queryByText(/is awake, but/)).toBeNull();
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);
  });

  it("puts the message back in this task's composer on the suspended sandbox, and says so where the line was", async () => {
    await mountHeld();

    answerSandboxRows([rowIn("suspended")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const taskSurface = newConversationSurfaceKey("epic-1");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
    // Recorded to resume, so the composer's Send wakes it in this task once
    // the composer shows the draft. Nothing is staged or pinned before then.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox,
    ).toMatchObject({
      target: {
        kind: "existing",
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        name: "api-refactor",
        verb: "resume",
      },
      clientRequestId: null,
    });
    expect(readStagedSandbox(taskSurface)).toBeNull();
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey("epic-1")
      ],
    ).toBe(TASK_PIN_HOST);
    // A rest is nobody's gesture: nothing opens on its own.
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain("build-box is suspended");
    expect(line.textContent).not.toContain("wasn't sent");

    fireEvent.click(within(line).getByRole("button", { name: "Open draft" }));

    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
      hostId: null,
    });

    // A reload before the Send: the draft puts the sandbox back on its
    // composer, and the composer's Send takes it, so it wakes the same
    // sandbox here.
    await reloadPendingSandboxStores();
    await reloadTaskDrafts();
    expect(readStagedSandbox(taskSurface)).toBeNull();
    renderHook(() => useNewConversationReturnedSandbox("epic-1", null));
    expect(readStagedSandbox(taskSurface)).toMatchObject({
      phase: "staged",
      target: { kind: "existing", sandboxId: SANDBOX_ID, verb: "resume" },
    });
    const handed = sendFromTaskComposer(taskSurface);
    expect(usePendingSandboxSendStore.getState().sends[handed]?.epicId).toBe(
      "epic-1",
    );
    expect(readStagedSandbox(pendingSendSurfaceKey(handed))).toMatchObject({
      target: {
        kind: "existing",
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
      },
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox,
    ).toBeUndefined();
  });

  it("takes the given-back sandbox off the task composer when it closes, and back on when it reopens", async () => {
    await mountHeld();
    answerSandboxRows([rowIn("suspended")], FRESH + 1);
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const taskSurface = newConversationSurfaceKey("epic-1");
    const composer = renderHook(() =>
      useNewConversationReturnedSandbox("epic-1", null),
    );

    composer.unmount();
    expect(readStagedSandbox(taskSurface)).toBeNull();

    renderHook(() => useNewConversationReturnedSandbox("epic-1", null));
    expect(readStagedSandbox(taskSurface)).toMatchObject({
      phase: "staged",
      target: { kind: "existing", sandboxId: SANDBOX_ID, verb: "resume" },
    });
  });

  it("keeps a second message given back to the same composer across a reload", async () => {
    await mountHeld();
    answerSandboxRows([rowIn("suspended")], FRESH + 1);
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const taskSurface = newConversationSurfaceKey("epic-1");
    // Only the composer from here: this window gives the second message back.
    cleanup();
    renderHook(() => useNewConversationReturnedSandbox("epic-1", null));
    const handed = sendFromTaskComposer(taskSurface);
    act(() => {
      useNewConversationModalStore.getState().clearDraft("epic-1", null);
    });

    const ownership = holdPendingSandboxSendOwnership(handed);
    try {
      await act(async () => {
        await ownership.ready;
      });
      act(() => {
        returnPendingSandboxSendToSandbox(handed, {
          kind: "stage",
          target: RESUME_TARGET,
          clientRequestId: null,
        });
      });
    } finally {
      ownership.release();
    }
    await reloadPendingSandboxStores();
    await reloadTaskDrafts();
    renderHook(() => useNewConversationReturnedSandbox("epic-1", null));

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT });
    expect(readStagedSandbox(taskSurface)).toMatchObject({
      phase: "staged",
      target: { kind: "existing", sandboxId: SANDBOX_ID, verb: "resume" },
    });
  });

  it("leaves another sandbox the person staged in the task's composer, and saves the message in drafts", async () => {
    await mountHeld();
    const taskSurface = newConversationSurfaceKey("epic-1");
    const otherSandbox: StagedSandboxTarget = {
      ...RESUME_TARGET,
      hostId: "other-sbx-host",
      sandboxId: "sbx-2",
      name: "other-box",
    };
    act(() => {
      useStagedSandboxStore.getState().stage(taskSurface, otherSandbox);
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey("epic-1"), "other-sbx-host");
    });

    answerSandboxRows([rowIn("suspended")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(readStagedSandbox(taskSurface)).toMatchObject({
      phase: "staged",
      target: otherSandbox,
    });
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey("epic-1")
      ],
    ).toBe("other-sbx-host");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content,
    ).not.toEqual(MESSAGE_CONTENT);
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: MESSAGE_CONTENT, settings: PICKED_SETTINGS, closed: true },
    ]);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    const line = await screen.findByTestId("sandbox-stopped-line");
    expect(line.textContent).toContain("build-box is suspended");
    expect(line.textContent).toContain(
      "build-box is suspended. Your message wasn't sent. It's saved in your drafts.",
    );
    expect(
      within(line).getByRole("button", { name: "Open draft" }),
    ).toBeDefined();
  });

  it("keeps the resting sandbox on the message's draft when the task's composer holds another message", async () => {
    act(() => {
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
    });
    await mountHeld();
    const before = composerStages();

    answerSandboxRows([rowIn("suspended")], FRESH + 1);

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      {
        content: MESSAGE_CONTENT,
        closed: true,
        returnedSandbox: {
          target: {
            kind: "existing",
            hostId: SANDBOX_HOST,
            sandboxId: SANDBOX_ID,
            name: "api-refactor",
            verb: "resume",
          },
          clientRequestId: null,
        },
      },
    ]);
    expectOnlyTheRecordWritten(before);
  });

  it("keeps the awake sandbox on a cancelled message's draft when the task's composer holds another message", async () => {
    act(() => {
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", OCCUPIED_NEW_CHAT_CONTENT);
    });
    await mountHeld();
    const before = composerStages();

    fireEvent.click(screen.getByTestId("sandbox-setup-cancel"));

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      {
        content: MESSAGE_CONTENT,
        returnedSandbox: {
          target: {
            kind: "existing",
            hostId: SANDBOX_HOST,
            sandboxId: SANDBOX_ID,
            name: "api-refactor",
          },
          clientRequestId: null,
        },
      },
    ]);
    expectOnlyTheRecordWritten(before);
  });

  it("puts a cancelled message back in this task's composer on the awake sandbox", async () => {
    await mountHeld();
    const before = composerStages();

    fireEvent.click(screen.getByTestId("sandbox-setup-cancel"));

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const taskSurface = newConversationSurfaceKey("epic-1");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT, settings: PICKED_SETTINGS });
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey("epic-1")
      ],
    ).toBe(SANDBOX_HOST);
    // Awake: the pick is the host itself, as the picker makes it, and the
    // task draft records the sandbox for its composer to decide on.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox,
    ).toMatchObject({
      target: { kind: "existing", hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID },
      clientRequestId: null,
    });
    expect(readStagedSandbox(taskSurface)).toBeNull();
    expectOnlyTheRecordWritten(before);
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
      hostId: null,
    });
  });

  it("stops saying the sandbox is awake and offers no Retry applying while it suspends", async () => {
    await mountHeld();

    answerSandboxRows([rowIn("suspending")], FRESH + 1);

    await waitFor(() => {
      expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
    });
    const line = screen.getByTestId("sandbox-setup-line");
    expect(line.textContent).not.toMatch(/is awake/);
    expect(line.textContent).not.toMatch(/You pay while it is awake/);
    expect(line.textContent).toMatch(/'s settings didn't apply on /);
    expect(mocks.repairFinishers).toHaveLength(0);
    expect(mocks.wake).not.toHaveBeenCalled();
  });
});

describe("a send whose created sandbox stalled on credits or settings while it was still being created", () => {
  const FRESH = Date.now() + 60_000;
  const BLOCKERS = [
    ["frozen", { frozen: true }, /credits/i],
    ["unconfigured", { guestConfigured: false }, /retry applying/i],
  ] as const;
  const KINDS = ["chat", "fork", "terminal"] as const;

  it.each(
    KINDS.flatMap((kind) =>
      BLOCKERS.map(
        ([label, row, remedy]) => [kind, label, row, remedy] as const,
      ),
    ),
  )(
    "keeps a %s send's message and remedy for a %s sandbox, then resumes the same sandbox once on a fresh repaired row, with no other create or wake",
    async (kind, _label, row, remedy) => {
      seed({
        ...SEEDED,
        send: SEND_BY_KIND[kind],
        phase: "creating",
        created: true,
      });
      const stalled = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
        ...row,
      });
      mocks.listSandboxes.mockResolvedValue(listAnswers([stalled]));
      answerSandboxRows([stalled], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(screen.getByTestId("pending-sandbox-sends").textContent).toMatch(
          remedy,
        );
      });
      if (kind === "chat") {
        expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
          "fix the login bug",
        );
      }
      expect(createChatCalls()).toEqual([]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();

      const repaired = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
        guestConfigured: true,
        phase: "ready",
      });
      mocks.listSandboxes.mockResolvedValue(listAnswers([repaired]));
      answerSandboxRows([repaired], FRESH + 1);
      if (kind === "terminal") {
        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(createChatCalls()).toEqual([]);
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      } else {
        await waitForCreateChats(1);
        expect(createChatCalls()).toHaveLength(1);
      }
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    },
  );
});

describe("a send whose sandbox has no id yet", () => {
  let restoreLocks: () => void = () => undefined;
  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(() => {
    restoreLocks();
  });

  it.each(["chat", "fork", "terminal"] as const)(
    "offers no Stop to a %s send before its sandbox exists, sends no stop, keeps Choose another host, and keeps Cancel unless it only opens a terminal",
    async (kind) => {
      seed({
        ...SEEDED,
        send: SEND_BY_KIND[kind],
        phase: "creating",
        created: false,
        elapsedSeconds: 120,
      });
      answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
      mount();
      await screen.findByTestId("sandbox-setup-line");
      act(() => {
        useStagedSandboxStore.getState().report(SURFACE, {
          failure: { kind: "settings", code: "SBX-0520" },
        });
      });

      expect(
        await screen.findByTestId("sandbox-setup-choose-another-host"),
      ).toBeDefined();
      // A terminal send holds no message to cancel.
      if (kind === "terminal") {
        expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
        expect(
          screen.getByTestId("sandbox-setup-line").textContent,
        ).not.toContain("Your message waits until they apply.");
      } else {
        expect(screen.getByTestId("sandbox-setup-cancel")).toBeDefined();
      }
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    },
  );
});

describe("an unclaimed send at its handoff whose sandbox is frozen or unconfigured", () => {
  const FRESH = Date.now() + 60_000;
  const BLOCKERS = [
    ["frozen", { frozen: true }, /credits/i],
    ["unconfigured", { guestConfigured: false }, /retry applying/i],
  ] as const;

  it.each(["chat", "terminal"] as const)(
    "cold return keeps a rehydrated %s on the original pair through a null guest report",
    async (kind) => {
      seed({ ...SEEDED, send: SEND_BY_KIND[kind] });
      const failure = {
        kind: "settings",
        code: "settings",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      } as const;
      useStagedSandboxStore.getState().report(SURFACE, { failure });
      await reloadPendingSandboxStores();
      expect(readStagedSandbox(SURFACE)?.failure).toEqual(failure);
      act(() => useSetupAfter.setState(new Map(), true));
      expect(useSetupAfter.getState().size).toBe(0);
      const answer = setupAnswers();
      const row = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        guestConfigured: null,
        phase: "ready",
      });
      observeSandboxSetup([offlineSandboxHost(SANDBOX_HOST)], new Set());
      observeSandboxSetup([sandboxHostEntry(SANDBOX_HOST, null)], new Set());
      await answer(row, FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      await settleAsyncWork();
      expect(createChatCalls(), "rehydrated guest released chat").toEqual([]);
      expect(
        mocks.openTile,
        "rehydrated guest opened terminal",
      ).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)?.failure).toEqual(failure);
      await answer(
        { ...row, guestConfigured: true, phase: "starting" },
        FRESH + 1,
      );
      expect(createChatCalls()).toEqual([]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)?.failure).toEqual(failure);
      await answer(
        { ...row, guestConfigured: true, phase: "ready" },
        FRESH + 2,
      );
      if (kind === "chat") await waitForCreateChats(1);
      else await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      await settleAsyncWork();
      expect(createChatCalls()).toHaveLength(kind === "chat" ? 1 : 0);
      expect(mocks.openTile).toHaveBeenCalledTimes(kind === "chat" ? 0 : 1);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
    },
  );

  async function mountWaitingOnSettings(kind: "terminal" | "chat") {
    seed({ ...SEEDED, send: SEND_BY_KIND[kind] });
    const row = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    });
    mocks.listSandboxes.mockResolvedValue(listAnswers([row]));
    answerSandboxRows([row], FRESH);
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mocks.settingsStatus = undefined;
    mocks.settingsReady = false;
    mount();
    await screen.findByTestId("pending-sandbox-sends");
    await settleAsyncWork();
  }

  it("does not record a failed settings receipt after a same-episode ready receipt lands", async () => {
    await mountWaitingOnSettings("chat");
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    mocks.afterSettingsRender = answerReadySettings;
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(readStagedSandbox(SURFACE)?.failure).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
  });

  it("refreshes a recorded settings failure when failed steps change on the same admission", async () => {
    await mountWaitingOnSettings("chat");
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    mocks.settingsReady = false;
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
      kind: "settings",
      steps: { notApplied: ["Variables"] },
    });

    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "secret", status: "failed" }],
    };
    mocks.settingsReady = false;
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
      kind: "settings",
      steps: { notApplied: ["Secrets"] },
    });
  });

  it("keeps a terminal pending when its ready receipt turns unready after render", async () => {
    await mountWaitingOnSettings("terminal");
    answerReadySettings();
    mocks.afterSettingsRender = () => {
      mocks.settingsStatus = {
        principal: { kind: "personal" },
        items: [{ kind: "variable", status: "pending" }],
      };
      mocks.settingsReady = false;
    };
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    answerReadySettings();
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID],
    ).toBeUndefined();
  });

  it("keeps an outage setup hold across an omitted list until the host returns", () => {
    const row = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
    });
    act(() => observeSandboxSetup([], new Set([SANDBOX_HOST])));
    act(() => recordSetupRead([], nextListRead()));
    act(() => recordSetupRead([row], nextListRead()));
    const held = renderHook(() =>
      useSandboxSetupHeld(row, { isError: false }, null),
    );
    expect(held.result.current).toBe("held");

    act(() => {
      observeSandboxSetup([sandboxHostEntry(SANDBOX_HOST, null)], new Set());
      recordSetupRead([row], nextListRead());
    });
    expect(held.result.current).not.toBe("held");
  });

  it("admits a fresh ready guest with the legacy applied settings receipt", async () => {
    seed(SEEDED);
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: {
        kind: "settings",
        code: "SBX-0520",
        steps: { applied: [], notApplied: ["Variables"] },
      },
    });
    await reloadPendingSandboxStores();
    expect(LEGACY_V11_SETTINGS_INPUT).not.toHaveProperty("planes");
    expect(LEGACY_V11_SETTINGS_INPUT).not.toHaveProperty(
      "sandboxSettingsOperationId",
    );
    mocks.stagedReceipt = LEGACY_APPLIED_STATUS;
    mocks.settingsStatus = LEGACY_APPLIED_STATUS;
    mocks.settingsReady = true;
    const answer = setupAnswers();
    observeSandboxSetup([offlineSandboxHost(SANDBOX_HOST)], new Set());
    observeSandboxSetup([sandboxHostEntry(SANDBOX_HOST, null)], new Set());
    await answer(
      sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        guestConfigured: true,
        phase: "ready",
      }),
      FRESH,
    );
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await waitForCreateChats(1);
    expect(createChatCalls()).toHaveLength(1);
  });

  it.each(
    (["chat", "fork"] as const).flatMap((kind) =>
      BLOCKERS.map(
        ([label, row, remedy]) => [kind, label, row, remedy] as const,
      ),
    ),
  )(
    "shows the %s send's %s remedy, keeps the message, sends and wakes nothing, then resumes once when repaired",
    async (kind, label, row, remedy) => {
      seed({
        ...SEEDED,
        send: kind === "fork" ? { request: FORK_REQUEST } : {},
        phase: "handoff",
        created: true,
      });
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            ...row,
          }),
        ],
        FRESH,
      );
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(screen.getByTestId("pending-sandbox-sends").textContent).toMatch(
          remedy,
        );
      });
      if (label === "unconfigured") {
        expect(
          screen.getByTestId("sandbox-setup-retry-applying"),
        ).toBeDefined();
      }
      if (kind === "chat") {
        expect(screen.getByTestId("pending-sandbox-message").textContent).toBe(
          "fix the login bug",
        );
      }
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();

      const awake = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "awake",
      });
      if (label === "unconfigured") {
        answerSandboxRows([awake], FRESH + 1);
        await settleAsyncWork();
        expect(createChatCalls()).toEqual([]);
      }
      answerSandboxRows(
        [{ ...awake, guestConfigured: true, phase: "ready" }],
        FRESH + 2,
      );
      await waitForCreateChats(1);
      expect(createChatCalls()).toHaveLength(1);
      expect(mocks.wake).not.toHaveBeenCalled();
    },
  );
  describe("rejected terminal placement", () => {
    function prepare(registration: "cold" | "warm") {
      const hostId =
        registration === "cold"
          ? "sbx-placement-first-registration"
          : SANDBOX_HOST;
      seed({ ...SEEDED, send: SEND_BY_KIND.terminal });
      if (registration === "cold") {
        expect(readHostRegistrationEpoch(hostId)).toBe(0);
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { createdHostId: hostId });
      } else {
        const entry = mocks.findById(hostId);
        if (entry === null) throw new Error("Expected a registered sandbox");
        observeHostRegistration(hostId, entry);
      }
      answerHost(hostId, CODEX_READY);
      mocks.terminalPlaced = false;
      onTestFinished(() => {
        mocks.terminalPlaced = true;
      });
      return sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId,
        state: "awake",
        guestConfigured: true,
        phase: "ready",
      });
    }

    function expectRejected() {
      expect(getEpicTerminalDurableCreateJobsSnapshot()).toHaveLength(0);
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
    }

    async function rejectOnce(row: SandboxSummary) {
      const view = mount();
      await settleAsyncWork();
      expectRejected();
      expect(mocks.openTile.mock.calls).toMatchObject([
        [
          {
            node: { type: "terminal", authority: "host", hostId: row.hostId },
            target: { tabId: "tab-1" },
            gesture: "explicit",
            source: "direct_ui",
          },
          "automatic",
        ],
      ]);
      mocks.terminalPlaced = true;
      return view;
    }

    function expectRecovered(hostId: string) {
      expect(mocks.openTile).toHaveBeenCalledTimes(2);
      expect(mocks.openTile.mock.calls[1]).toEqual(
        mocks.openTile.mock.calls[0],
      );
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeUndefined();
      expect(getEpicTerminalDurableCreateJobsSnapshot()).toMatchObject([
        { request: { hostId }, status: "accepted" },
      ]);
    }

    it.each(["cold", "warm"] as const)(
      "keeps an unplaced terminal send pending and completes it after placement succeeds (%s registration)",
      async (registration) => {
        const row = prepare(registration);
        const before = readHostRegistrationEpoch(row.hostId);
        answerSandboxRows([row], FRESH);
        await rejectOnce(row);
        expect(readHostRegistrationEpoch(row.hostId)).toBe(
          registration === "cold" ? before + 1 : before,
        );

        // Placement would now succeed, but no new read has arrived.
        notifyAnswerListeners();
        expectRejected();
        answerSandboxRows([row], FRESH + 1);
        await settleAsyncWork();
        expectRecovered(row.hostId);
      },
    );

    function currentSequence(): number {
      const response = mocks.setupAnswer;
      if (response === null) throw new Error("Expected a list response");
      const sequence = sandboxListReadSequence(response);
      if (sequence === null) throw new Error("Expected a dispatched list read");
      return sequence;
    }

    it("allows a distinct list read in the same millisecond on the same admission", async () => {
      const row = prepare("warm");
      const answer = setupAnswers();
      const clock = vi.spyOn(Date, "now").mockReturnValue(FRESH);
      try {
        await answer(row, FRESH);
        const first = currentSequence();
        const stamp = setupFor(row.hostId)?.stamp;
        expect(stamp).toBeDefined();
        await rejectOnce(row);
        notifyAnswerListeners();
        expectRejected();
        await answer(row, FRESH);
        expect(currentSequence()).toBeGreaterThan(first);
        expect(setupFor(row.hostId)?.stamp).toBe(stamp);
        expectRecovered(row.hostId);
      } finally {
        clock.mockRestore();
      }
    });

    it.each(["admission", "registration"] as const)(
      "requires ready settings after replacement of the %s with the displayed list unchanged",
      async (replacement) => {
        const row = prepare("warm");
        answerSandboxRows([row], FRESH);
        await rejectOnce(row);
        mocks.settingsReady = false;
        if (replacement === "admission") {
          const stamp = setupFor(row.hostId)?.stamp;
          expect(stamp).toBeDefined();
          act(() => {
            recordSetupRead([{ ...row, phase: "starting" }], nextListRead());
            recordSetupRead([row], nextListRead());
          });
          expect(setupFor(row.hostId)?.stamp).toBeGreaterThan(stamp ?? 0);
        } else {
          const epoch = readHostRegistrationEpoch(row.hostId);
          const find = mocks.findById.getMockImplementation();
          if (!find) throw new Error("Expected the host directory");
          mocks.findById.mockImplementation((id) => {
            const entry = find(id);
            return id === row.hostId && entry !== null
              ? { ...entry, websocketUrl: "ws://replacement.test" }
              : entry;
          });
          notifyAnswerListeners();
          expect(readHostRegistrationEpoch(row.hostId)).toBeGreaterThan(epoch);
        }
        expectRejected();
        answerReadySettings();
        notifyAnswerListeners();
        await settleAsyncWork();
        expectRecovered(row.hostId);
      },
    );

    it("ignores a stale read and a fresh read withdrawn before the open", async () => {
      const row = prepare("warm");
      answerSandboxRows([row], FRESH);
      await rejectOnce(row);
      answerSandboxRows([row], 0);
      expectRejected();
      mocks.afterSettingsRender = () => {
        mocks.settingsReady = false;
      };
      answerSandboxRows([row], FRESH + 1);
      expectRejected();
      answerReadySettings();
      notifyAnswerListeners();
      await settleAsyncWork();
      expectRecovered(row.hostId);
    });

    it("allows the remounted strip to recover the same saved request", async () => {
      const row = prepare("warm");
      answerSandboxRows([row], FRESH);
      const view = await rejectOnce(row);
      view.unmount();
      await settleAsyncWork();
      expect(ownsPendingSandboxSend(SEND_ID)).toBe(false);
      expectRejected();
      mount();
      await settleAsyncWork();
      expectRecovered(row.hostId);
    });

    function openManually() {
      fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
      fireEvent.click(
        screen.getByTestId("sandbox-setup-booting-open-terminal"),
      );
    }

    it("allows a manual open on the rejected read without repeating the automatic open", async () => {
      const row = prepare("warm");
      answerSandboxRows([row], FRESH);
      await rejectOnce(row);
      openManually();
      await settleAsyncWork();
      expect(mocks.openTile).toHaveBeenCalledTimes(2);
      expect(mocks.openTile).toHaveBeenLastCalledWith(
        mocks.openTile.mock.calls[0][0],
        "user",
      );
      expect(getEpicTerminalDurableCreateJobsSnapshot()).toMatchObject([
        { request: { hostId: row.hostId }, status: "accepted" },
      ]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeUndefined();
      expect(readStagedSandbox(SURFACE)).toBeNull();

      answerSandboxRows([row], FRESH + 1);
      await settleAsyncWork();
      expect(mocks.openTile).toHaveBeenCalledTimes(2);
    });

    it.each(["chat", "message"] as const)(
      "keeps the pending %s when a manual terminal opens alongside it",
      async (kind) => {
        if (kind === "chat") seed(SEEDED);
        else
          seed({
            ...SEEDED,
            send: { request: { kind, chatId: "existing-chat" } },
          });
        answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
        if (kind === "chat") mount();
        else mountInChat();
        openManually();
        await settleAsyncWork();
        expect(getEpicTerminalDurableCreateJobsSnapshot()).toMatchObject([
          { request: { hostId: SANDBOX_HOST }, status: "accepted" },
        ]);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID],
        ).toMatchObject({
          request: { kind },
          delivery: null,
        });
        expect(readStagedSandbox(SURFACE)?.createdHostId).toBe(SANDBOX_HOST);
      },
    );

    it("keeps the terminal request if manual placement also declines", async () => {
      const row = prepare("warm");
      answerSandboxRows([row], FRESH);
      await rejectOnce(row);
      mocks.terminalPlaced = false;
      openManually();
      await settleAsyncWork();
      expect(mocks.openTile).toHaveBeenCalledTimes(2);
      expect(getEpicTerminalDurableCreateJobsSnapshot()).toHaveLength(0);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(readStagedSandbox(SURFACE)?.createdHostId).toBe(row.hostId);
    });

    it("keeps a replacement target installed during manual placement", async () => {
      const row = prepare("warm");
      const rows = [
        row,
        sandboxSummaryFixture({
          id: "newer-sandbox-id",
          hostId: TASK_PIN_HOST,
          state: "awake",
          guestConfigured: false,
          environmentId: PERSONAL_ENVIRONMENT_ID,
        }),
      ];
      mocks.listSandboxes.mockResolvedValue(listAnswers(rows));
      answerSandboxRows(rows, FRESH);
      await rejectOnce(row);
      mocks.openTile.mockImplementationOnce(() => {
        useStagedSandboxStore.getState().report(SURFACE, {
          createdSandboxId: "newer-sandbox-id",
          createdHostId: TASK_PIN_HOST,
        });
      });
      openManually();
      await settleAsyncWork();
      expect(getEpicTerminalDurableCreateJobsSnapshot()).toMatchObject([
        { request: { hostId: row.hostId }, status: "accepted" },
      ]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(readStagedSandbox(SURFACE)?.createdSandboxId).toBe(
        "newer-sandbox-id",
      );
      expect(readStagedSandbox(SURFACE)?.createdHostId).toBe(TASK_PIN_HOST);
    });
  });

  it("does not open a ready terminal target after this send's stage is replaced post-render", async () => {
    await mountWaitingOnSettings("terminal");
    const rows = [
      ...mocks.sandboxes,
      sandboxSummaryFixture({
        id: "newer-sandbox-id",
        hostId: TASK_PIN_HOST,
        state: "awake",
        guestConfigured: false,
        environmentId: PERSONAL_ENVIRONMENT_ID,
      }),
    ];
    mocks.listSandboxes.mockResolvedValue(listAnswers(rows));
    answerSandboxRows(rows, FRESH + 1);
    answerReadySettings();
    mocks.afterSettingsRender = () => {
      useStagedSandboxStore.getState().report(SURFACE, {
        createdSandboxId: "newer-sandbox-id",
        createdHostId: TASK_PIN_HOST,
      });
    };
    notifyAnswerListeners();
    await settleAsyncWork();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(readStagedSandbox(SURFACE)?.createdHostId).toBe(TASK_PIN_HOST);
  });

  it.each(BLOCKERS)(
    "keeps a terminal ask's %s remedy, opens and wakes nothing, then opens exactly one tile and ends when repaired",
    async (label, row, remedy) => {
      seed({
        ...SEEDED,
        send: { request: { kind: "terminal" }, text: "" },
        phase: "handoff",
        created: true,
      });
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            ...row,
          }),
        ],
        FRESH,
      );
      mount();

      await waitFor(() => {
        expect(screen.getByTestId("pending-sandbox-sends").textContent).toMatch(
          remedy,
        );
      });
      if (label === "unconfigured") {
        expect(
          screen.getByTestId("sandbox-setup-retry-applying"),
        ).toBeDefined();
      }
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();

      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            guestConfigured: true,
            phase: "ready",
          }),
        ],
        FRESH + 1,
      );
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(createChatCalls()).toEqual([]);
    },
  );
});

describe("a send whose stored record says its sandbox ended while local memory still waits", () => {
  it.each(["chat", "fork"] as const)(
    "sends no %s create, keeps the stored ending, and recovers it after a delayed storage write with no event",
    async (kind) => {
      seed({
        ...SEEDED,
        send: kind === "fork" ? { request: FORK_REQUEST } : {},
        phase: "handoff",
        created: true,
      });
      // Another window ended it: the record key changes, no storage event fires.
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        SEND_ID,
      );
      const raw = localStorage.getItem(key);
      if (raw === null) throw new Error("expected the persisted send");
      const ended = { ...sendOf(raw), dispatch: null, ended: true };
      localStorage.setItem(key, JSON.stringify(ended));
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expectSendRecovered(kind);
      const after = localStorage.getItem(key);
      // Removed once recovered; never rewritten as a live record.
      expect(
        after === null || after === "null" || sendOf(after).ended === true,
      ).toBe(true);
    },
  );
});

describe("a durable dispatch claim and its sandbox's lifecycle", () => {
  const FRESH = Date.now() + 60_000;
  const KINDS = ["chat", "fork"] as const;
  type Kind = (typeof KINDS)[number];
  const TEAM_CONFIGURATION: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-1",
    teamName: "Acme",
    environmentId: "env-acme",
  };
  // The host makes every chat it creates here a bot, a fork included.
  const CREATING_LINE = "Creating bot…";
  const UNCERTAIN_LINE = "Couldn't confirm the bot was created.";
  const RESTING = ["suspended", "stopped"] as const;
  const GONE = ["failed", "destroying", "destroyed", "gone"] as const;
  const byKind = <T,>(values: ReadonlyArray<T>) =>
    KINDS.flatMap((kind) => values.map((value) => [kind, value] as const));

  function rowIn(
    state:
      | "suspended"
      | "stopped"
      | "awake"
      | "failed"
      | "destroying"
      | "destroyed",
  ): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      ...(state === "awake"
        ? { guestConfigured: true, phase: "ready" as const }
        : {}),
    });
  }

  /** A sent message waiting on a sandbox that froze, as this person sees it. */
  async function renderCreditBlockedMessage({
    configuration,
    environmentRole,
    environmentLoading,
    environmentFailed,
  }: {
    readonly configuration: SandboxPageConfiguration;
    readonly environmentRole: "admin" | "editor" | "viewer" | null;
    readonly environmentLoading: boolean;
    readonly environmentFailed: boolean;
  }): Promise<HTMLElement> {
    if (configuration.kind === "team") {
      mocks.authUser = createAuthenticatedUserFixture({
        teamSubscriptions: [
          {
            ...teamSubscription(0),
            teamID: "team-1",
            team: {
              ...teamSubscription(0).team,
              id: "team-1",
              slug: "Acme",
            },
          },
        ],
      });
    }
    environmentListAnswer.role = environmentRole;
    environmentListAnswer.loading = environmentLoading;
    environmentListAnswer.failed = environmentFailed;
    environmentListAnswer.personalEnvironmentId =
      configuration.kind === "personal" ? PERSONAL_ENVIRONMENT_ID : null;
    const input: PendingSandboxSendDispatch["input"] = {
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      parentId: null,
      chatId: "chat-credit-blocked",
      workspaceMode: "folderless",
      worktreeIntent: null,
      settings: PICKED_SETTINGS,
      title: "",
      initialMessage: {
        messageId: "message-credit-blocked",
        clientActionId: "action-credit-blocked",
        content: sendable(MESSAGE_CONTENT),
        sender: { type: "user", userId: AUTHENTICATED_USER_FIXTURE_ID },
        settings: PICKED_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
      },
    };
    const delivery = {
      chatId: input.chatId,
      hostId: SANDBOX_HOST,
      sandboxId: SANDBOX_ID,
      readySeconds: 24,
    };
    const sandboxRow = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "suspended",
      frozen: true,
      createdBy:
        configuration.kind === "team"
          ? { userId: AUTHENTICATED_USER_FIXTURE_ID, displayName: "Viewer" }
          : null,
      environmentId:
        configuration.kind === "team"
          ? configuration.environmentId
          : PERSONAL_ENVIRONMENT_ID,
    });
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: SEND_ID,
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        request: { kind: "message", chatId: input.chatId },
        // The claim has asked for an observation, so a row read after it
        // counts; a claim that has not yet reads every row as unknown.
        observationRequestedAt: 1_000,
        dispatch: {
          input,
          status: "uncertain",
          delivery,
          blocker: "credits",
        },
      }),
    );
    answerHost(SANDBOX_HOST, CODEX_READY);
    mountInChatWithBillingRuntime(input.chatId);
    const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
    answerSandboxRows([sandboxRow], Date.now() + 60_000);
    return dispatch;
  }

  it.each([
    {
      role: "Editor",
      configuration: TEAM_CONFIGURATION,
      environmentRole: "editor",
      environmentLoading: false,
      environmentFailed: false,
      expected: "Acme's credits ran out.",
      remedy: "Details",
    },
    {
      role: "Viewer",
      configuration: TEAM_CONFIGURATION,
      environmentRole: "viewer",
      environmentLoading: false,
      environmentFailed: false,
      expected: "Acme's credits ran out.",
      remedy: "Details",
    },
    {
      role: "role loading",
      configuration: TEAM_CONFIGURATION,
      environmentRole: null,
      environmentLoading: true,
      environmentFailed: false,
      expected: "Acme's credits ran out.",
      remedy: "Details",
    },
    {
      role: "environment list failed",
      configuration: TEAM_CONFIGURATION,
      environmentRole: null,
      environmentLoading: false,
      environmentFailed: true,
      expected: "Acme's credits ran out.",
      remedy: "Details",
    },
    {
      role: "Admin",
      configuration: TEAM_CONFIGURATION,
      environmentRole: "admin",
      environmentLoading: false,
      environmentFailed: false,
      expected: "Add credits to resume this sandbox.",
      remedy: "Add credits",
    },
    {
      role: "Personal",
      configuration: { kind: "personal" },
      environmentRole: null,
      environmentLoading: false,
      environmentFailed: false,
      expected: "Add credits to resume this sandbox.",
      remedy: "Add credits",
    },
  ] as const)(
    "renders the pending message's credit line for a $role",
    async ({ expected, remedy, ...asker }) => {
      const dispatch = await renderCreditBlockedMessage(asker);
      await waitFor(() => {
        expect(within(dispatch).getByText(expected)).toBeTruthy();
      });
      expect(
        within(dispatch).getByRole("button", { name: remedy }),
      ).toBeTruthy();
    },
  );

  it.each(BUYING_CASES)(
    "tells a team member who may not buy nothing about buying on $name",
    async (buyingCase) => {
      billingShell.appStorefront = enterBuyingCase(buyingCase);
      openedLinks.mockClear();
      onTestFinished(() => {
        leaveBuyingCase();
        billingShell.appStorefront = null;
      });

      const dispatch = await renderCreditBlockedMessage({
        configuration: TEAM_CONFIGURATION,
        environmentRole: "viewer",
        environmentLoading: false,
        environmentFailed: false,
      });

      await waitFor(() => {
        expect(
          within(dispatch).getByText("Acme's credits ran out."),
        ).toBeTruthy();
      });
      expect(
        within(dispatch).queryByRole("button", { name: "Add credits" }),
      ).toBeNull();
      expect(dispatch.textContent).not.toMatch(SAYS_OF_BUYING);
      fireEvent.click(
        within(dispatch).getByRole("button", { name: "Details" }),
      );
      expect(openedLinks).not.toHaveBeenCalled();
    },
  );

  it.each(BUYING_CASES)(
    "words a message waiting on the person's own frozen sandbox on $name",
    async (buyingCase) => {
      billingShell.appStorefront = enterBuyingCase(buyingCase);
      openedLinks.mockClear();
      onTestFinished(() => {
        leaveBuyingCase();
        billingShell.appStorefront = null;
      });
      const linked = buyingCase.offer === "link";

      const dispatch = await renderCreditBlockedMessage({
        configuration: { kind: "personal" },
        environmentRole: null,
        environmentLoading: false,
        environmentFailed: false,
      });

      await waitFor(() => {
        expect(
          within(dispatch).getByText(
            {
              link: "Add credits to resume this sandbox.",
              words:
                "This sandbox is out of credits. You can add credit on our website.",
              nothing: "This sandbox is out of credits.",
            }[buyingCase.offer],
          ),
        ).toBeTruthy();
      });
      expect(
        within(dispatch).queryByRole("button", { name: "Add credits" }) !==
          null,
      ).toBe(linked);
      if (buyingCase.offer === "nothing") {
        expect(dispatch.textContent).not.toMatch(SAYS_OF_BUYING);
      }
      fireEvent.click(
        within(dispatch).getByRole("button", {
          name: linked ? "Add credits" : "Details",
        }),
      );
      expect(openedLinks).toHaveBeenCalledTimes(linked ? 1 : 0);
    },
  );

  it.each(["pending", "failed"] as const)(
    "keeps an unknown-owner credits refusal actionable while the sandbox list is %s",
    async (listState) => {
      sandboxListState.pending = listState === "pending";
      sandboxListState.failed = listState === "failed";
      mocks.sandboxes = [];
      const input: PendingSandboxSendDispatch["input"] = {
        epicId: "epic-1",
        hostId: SANDBOX_HOST,
        parentId: null,
        chatId: `chat-credit-list-${listState}`,
        workspaceMode: "folderless",
        worktreeIntent: null,
        settings: PICKED_SETTINGS,
        title: "",
        initialMessage: {
          messageId: `message-credit-list-${listState}`,
          clientActionId: `action-credit-list-${listState}`,
          content: sendable(MESSAGE_CONTENT),
          sender: {
            type: "user",
            userId: AUTHENTICATED_USER_FIXTURE_ID,
          },
          settings: PICKED_SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
        },
      };
      usePendingSandboxSendStore.getState().add(
        pendingSend({
          id: SEND_ID,
          userId: AUTHENTICATED_USER_FIXTURE_ID,
          request: { kind: "message", chatId: input.chatId },
          dispatch: {
            input,
            status: "uncertain",
            delivery: {
              chatId: input.chatId,
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
              readySeconds: 24,
            },
            blocker: "credits",
          },
        }),
      );
      answerHost(SANDBOX_HOST, CODEX_READY);
      mountInChatWithBillingRuntime(input.chatId);

      const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
      expect(
        within(dispatch).queryByText("Add credits to resume this sandbox."),
      ).toBeNull();
      fireEvent.click(
        within(dispatch).getByRole("button", { name: "Details" }),
      );
      expect(useSandboxPageRequestStore.getState().request).toEqual({
        sandboxId: SANDBOX_ID,
        created: null,
        returnTo: null,
      });
    },
  );

  /** The same sandbox id, reported by a different host: not this claim's sandbox. */
  function rowOn(state: "awake" | "destroyed"): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: "another-host",
      state,
    });
  }

  function claimInput(kind: Kind): PendingSandboxSendDispatch["input"] {
    const common = {
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      parentId: null,
      chatId: `saved-${kind}-chat-id`,
      workspaceMode: "folderless" as const,
      worktreeIntent: null,
      settings: PICKED_SETTINGS,
    };
    if (kind === "fork") {
      return {
        ...common,
        title: FORK_REQUEST.title,
        initialMessage: null,
        forkSource: FORK_REQUEST.forkSource,
      };
    }
    return {
      ...common,
      title: "",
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
  }

  /** A claim as a reload finds it: its exact request saved, its stage gone. */
  async function seedClaim(
    kind: Kind,
    status: PendingSandboxSendDispatch["status"],
    sandboxId: string,
  ): Promise<PendingSandboxSendDispatch["input"]> {
    return seedClaimRecord(kind, sandboxId, { status });
  }

  /** A saved claim with the given status and, if any, the start it confirmed. */
  async function seedClaimRecord(
    kind: Kind,
    sandboxId: string,
    claim: Pick<PendingSandboxSendDispatch, "status" | "confirmedStart">,
  ): Promise<PendingSandboxSendDispatch["input"]> {
    const input = claimInput(kind);
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: SEND_ID,
        request:
          kind === "fork"
            ? FORK_REQUEST
            : { kind: "chat", parentId: null, placement: null },
        dispatch: {
          input,
          ...claim,
          delivery: {
            chatId: input.chatId,
            hostId: SANDBOX_HOST,
            sandboxId,
            readySeconds: 24,
          },
        },
      }),
    );
    await reloadPendingSandboxStores();
    return input;
  }

  function rowsFor(state: (typeof GONE)[number]): SandboxSummary[] {
    return state === "gone" ? [] : [rowIn(state)];
  }

  /** The claim ends: a chat's message waits in a closed Draft, a fork just ends. */
  function expectClaimReleased(kind: Kind): void {
    expect(screen.queryByText(CREATING_LINE)).toBeNull();
    expect(mocks.wake).not.toHaveBeenCalled();
    expectSendRecovered(kind);
  }

  async function waitForRelease(): Promise<void> {
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
  }

  it("cannot Cancel a refusal after another operation claims its delivery", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    try {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_UNAVAILABLE);
      mount();
      const cancel = within(
        await screen.findByTestId("sandbox-refusal-line"),
      ).getByRole("button", { name: "Cancel the message" });
      // Hold delivery on an unknown row, so this checks withdrawal rather than a result race.
      answerSandboxRows([], 0);
      const input = claimInput("chat");
      act(() => {
        useStagedSandboxStore.getState().report(SURFACE, { failure: null });
        expect(
          usePendingSandboxSendStore.getState().beginDispatch(SEND_ID, {
            input,
            status: "sending",
            delivery: {
              chatId: input.chatId,
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
              readySeconds: 24,
            },
          }),
        ).toBe(true);
        fireEvent.click(cancel);
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch?.input,
      ).toEqual(input);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toBeUndefined();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(
        screen.queryByRole("button", { name: "Cancel the message" }),
      ).toBeNull();
      expect(
        screen.queryByText(
          "Your message wasn't sent. It's back in the composer.",
        ),
      ).toBeNull();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
    } finally {
      restoreLocks();
    }
  });

  it.each(byKind(RESTING))(
    "never wakes a %s sandbox of a saved %s claim on its own: it reads as uncertain, and only Retry wakes it, then replays its exact input once awake",
    async (kind, state) => {
      const input = await seedClaim(kind, "sending", SANDBOX_ID);
      answerSandboxRows([rowIn(state)], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain(UNCERTAIN_LINE);
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toMatchObject({ status: "uncertain", input });
      });
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);

      fireEvent.click(retry);
      await waitFor(() => {
        expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
      });
      await settleAsyncWork();
      expect(createChatCalls()).toEqual([]);

      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
      expect(mocks.wake).toHaveBeenCalledTimes(1);
    },
  );

  it("shows Applying settings while a claimed message waits for a pending receipt", async () => {
    await seedClaim("chat", "sending", SANDBOX_ID);
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "pending" }],
    };
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Applying settings…");
    });
    await settleAsyncWork();
    expect(createChatCalls()).toEqual([]);
  });

  it.each([
    {
      label: "personal",
      principal: { kind: "personal" },
      environmentId: PERSONAL_ENVIRONMENT_ID,
      wakePayer: {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        displayName: "Viewer",
      },
      charge: "You pay while it is awake.",
    },
    {
      label: "team after another member woke it",
      principal: { kind: "team", teamName: "Acme" },
      environmentId: "env-acme",
      wakePayer: { userId: "another-member", displayName: "Other member" },
      charge: "Acme pays while it is awake.",
    },
    {
      label: "unknown",
      principal: null,
      environmentId: null,
      wakePayer: null,
      charge: "Charges apply while it is awake.",
    },
  ] as const)(
    "shows payer-aware setup details for a claimed send with $label ownership",
    async ({ principal, environmentId, wakePayer, charge }) => {
      await seedClaim("chat", "sending", SANDBOX_ID);
      const sandbox = { ...rowIn("awake"), environmentId, wakePayer };
      mocks.settingsStatus = {
        principal,
        items: [{ kind: "variable", status: "failed" }],
      };
      mocks.listSandboxes.mockResolvedValue(listAnswers([sandbox]));
      answerSandboxRows([sandbox], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const dispatch = within(
        await screen.findByTestId("pending-sandbox-dispatch"),
      );
      expect(
        await dispatch.findByText("Variables did not apply."),
      ).toBeTruthy();
      expect(
        dispatch.getByText("Your message waits until they apply."),
      ).toBeTruthy();
      expect(dispatch.getByText(charge)).toBeTruthy();
      if (principal?.kind !== "personal")
        expect(dispatch.queryByText("You pay while it is awake.")).toBeNull();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
    },
  );

  function settingsNeverAnswer(): void {
    mocks.settingsStatus = undefined;
    mocks.settingsReady = false;
  }

  /** Intercepts the store's live claim write and restores it on the current Zustand state. */
  function spyClaim(afterClaim: () => void) {
    const begin = usePendingSandboxSendStore.getState().beginDispatch;
    const claims = vi.fn((id: string, dispatch: PendingSandboxSendDispatch) => {
      const written = begin(id, dispatch);
      afterClaim();
      return written;
    });
    usePendingSandboxSendStore.setState({ beginDispatch: claims });
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ beginDispatch: begin });
    });
    return claims;
  }

  it("sends a claimed message on its claim's confirmation while the claimed row's own settings read has not answered", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    // The claim is made on ready settings; the claimed row's read never answers.
    const claims = spyClaim(settingsNeverAnswer);
    mount();

    await waitForCreateChats(1);
    await settleAsyncWork();
    expect(claims).toHaveBeenCalledTimes(1);
    expect(createChatCalls().map((call) => call.input)).toEqual([
      claims.mock.calls[0]?.[1].input,
    ]);
    expect(screen.queryByText("Applying settings…")).toBeNull();
  });

  it("claims on a re-admission's own settings when the re-admitting read keeps the rendered row", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    settingsNeverAnswer();
    const claims = spyClaim(() => undefined);
    mount();
    await settleAsyncWork();
    expect(claims).not.toHaveBeenCalled();

    act(() => {
      recordSetupRead(
        [{ ...rowIn("awake"), phase: "starting" }],
        nextListRead(),
      );
      recordSetupRead([rowIn("awake")], nextListRead());
    });
    answerReadySettings();
    notifyAnswerListeners();

    await waitForCreateChats(1);
    expect(claims).toHaveBeenCalledTimes(1);
  });

  it("sends a retried uncertain claim on the claiming page when its episode still holds and settings have not answered", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.createChatError = new HostRpcError({
      code: "RPC_ERROR",
      message: "Chat create failed.",
      requestId: "request-1",
      method: "epic.createChat",
      fatalDetails: null,
    });
    const claims = spyClaim(settingsNeverAnswer);
    mount();

    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch-retry"),
      ).toBeDefined();
    });
    expect(createChatCalls()).toHaveLength(1);

    mocks.createChatError = null;
    fireEvent.click(screen.getByTestId("pending-sandbox-dispatch-retry"));
    await waitForCreateChats(2);
    expect(createChatCalls()[1]?.input).toEqual(
      claims.mock.calls[0]?.[1].input,
    );
  });

  it.each([
    {
      receipt: "a live failed receipt",
      status: {
        principal: { kind: "personal" as const },
        items: [{ kind: "variable", status: "failed" }],
      },
      expectedCopy: "Variables",
    },
    {
      receipt: "a live unready receipt",
      status: {
        ...READY_SETTINGS_STATUS,
        desiredRevision: 2,
        receivedRevision: 2,
        appliedRevision: 1,
        items: [{ kind: "variable", status: "pending" }],
      },
      expectedCopy: "Applying settings…",
    },
  ])(
    "holds a claiming-page claim when environment.status answers with $receipt on the same start",
    async ({ status, expectedCopy }) => {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const claims = spyClaim(() => {
        mocks.settingsStatus = status;
        mocks.settingsReady = false;
      });
      mount();

      await waitFor(() => {
        expect(claims).toHaveBeenCalledTimes(1);
        expect(
          screen.getByTestId("pending-sandbox-dispatch").textContent,
        ).toContain(expectedCopy);
      });
      await settleAsyncWork();
      expect(createChatCalls()).toEqual([]);

      answerReadySettings();
      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls().map((call) => call.input)).toEqual([
        claims.mock.calls[0]?.[1].input,
      ]);
    },
  );

  it("holds a claim made in another window or before a reload until fresh settings answer", async () => {
    const row = rowIn("awake");
    const input = await seedClaimRecord("chat", SANDBOX_ID, {
      status: "sending",
      confirmedStart: {
        lastTransitionAt: row.lastTransitionAt,
        stamp: 999,
        page: performance.timeOrigin - 1,
      },
    });
    settingsNeverAnswer();
    answerSandboxRows([row], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Applying settings…");
    });
    await settleAsyncWork();
    expect(createChatCalls()).toEqual([]);

    answerReadySettings();
    answerSandboxRows([row], FRESH + 1);
    await waitForCreateChats(1);
    expect(createChatCalls().map((call) => call.input)).toEqual([input]);
  });

  it.each([
    {
      field: "websocketUrl",
      change: { websocketUrl: "ws://sbx-host-restarted.test" },
    },
    {
      field: "version",
      change: { version: "2.1.0" },
    },
    {
      field: "transportDialability",
      change: { transportDialability: "not-dialable" as const },
    },
  ])(
    "holds a claiming-page claim when host $field changes on the same lastTransitionAt until fresh settings answer",
    async ({ change }) => {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const findHost = mocks.findById.getMockImplementation();
      const claims = spyClaim(() => {
        settingsNeverAnswer();
        mocks.findById.mockImplementation((hostId) => {
          const entry = findHost?.(hostId) ?? null;
          return entry === null ? null : { ...entry, ...change };
        });
      });
      mount();

      await waitFor(() => {
        expect(claims).toHaveBeenCalledTimes(1);
        expect(
          screen.getByTestId("pending-sandbox-dispatch").textContent,
        ).toContain("Applying settings…");
      });
      await settleAsyncWork();
      expect(createChatCalls()).toEqual([]);

      answerReadySettings();
      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls().map((call) => call.input)).toEqual([
        claims.mock.calls[0]?.[1].input,
      ]);
    },
  );

  it.each(["layout", "preparation"])(
    "delivers a replacement request once when it arrives during %s",
    async (when) => {
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const started = deferred<void>();
      const release = deferred<void>();
      const prepare = vi
        .spyOn(annotationImages, "resolveAnnotationImageAtoms")
        .mockImplementationOnce(async () => {
          started.resolve();
          await release.promise;
          return [];
        });
      onTestFinished(() => prepare.mockRestore());
      const before = readStagedSandbox(SURFACE);
      if (!before) throw new Error("missing initial stage");
      const replacementRequestId = `${before.clientRequestId}:replacement`;
      const replace = () => {
        useStagedSandboxStore.getState().report(SURFACE, {
          clientRequestId: replacementRequestId,
        });
      };
      settingsNeverAnswer();
      mount();
      await settleAsyncWork();
      expect(prepare).not.toHaveBeenCalled();
      answerReadySettings();
      if (when === "layout") mocks.afterSettingsRender = replace;
      notifyAnswerListeners();
      await started.promise;
      if (when === "preparation") act(replace);
      expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe(
        replacementRequestId,
      );
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(createChatCalls()).toEqual([]);
      await act(async () => {
        release.resolve();
        await release.promise;
      });
      await settleAsyncWork();
      expect(prepare).toHaveBeenCalledTimes(when === "layout" ? 1 : 2);
      expect(createChatCalls()).toHaveLength(1);
    },
  );

  it("still holds a claiming-page claim when host registration flaps A -> B -> A on the same start", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const findHost = mocks.findById.getMockImplementation();
    let mutated = false;
    const claims = spyClaim(() => {
      settingsNeverAnswer();
      mutated = true;
      mocks.findById.mockImplementation((hostId) => {
        const entry = findHost?.(hostId) ?? null;
        return entry === null || !mutated
          ? entry
          : { ...entry, websocketUrl: "ws://sbx-host-b.test" };
      });
    });
    mount();

    await waitFor(() => {
      expect(claims).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Applying settings…");
    });
    await settleAsyncWork();
    expect(createChatCalls()).toEqual([]);

    // Host registration returns to A while settings remain unanswered.
    mutated = false;
    answerSandboxRows([rowIn("awake")], FRESH + 1);
    await settleAsyncWork();
    expect(
      screen.getByTestId("pending-sandbox-dispatch").textContent,
    ).toContain("Applying settings…");
    expect(createChatCalls()).toEqual([]);

    answerReadySettings();
    answerSandboxRows([rowIn("awake")], FRESH + 2);
    await waitForCreateChats(1);
    expect(createChatCalls().map((call) => call.input)).toEqual([
      claims.mock.calls[0]?.[1].input,
    ]);
  });

  it("holds a claiming-page claim when host registration flaps A -> B -> A synchronously between observations before dispatch renders", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const findHost = mocks.findById.getMockImplementation();
    const entryA = sandboxHostEntry(SANDBOX_HOST, null);
    const entryB = {
      ...entryA,
      websocketUrl: "wss://relay-b.invalid/attach",
    };
    mocks.findById.mockImplementation((hostId) =>
      hostId === SANDBOX_HOST ? entryA : (findHost?.(hostId) ?? null),
    );
    const claims = spyClaim(() => {
      settingsNeverAnswer();
      observeSandboxSetup([entryB], new Set());
      observeSandboxSetup([entryA], new Set());
    });
    mount();

    await waitFor(() => {
      expect(claims).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Applying settings…");
    });
    await settleAsyncWork();
    expect(createChatCalls()).toEqual([]);

    answerReadySettings();
    answerSandboxRows([rowIn("awake")], FRESH + 1);
    await waitForCreateChats(1);
    expect(createChatCalls().map((call) => call.input)).toEqual([
      claims.mock.calls[0]?.[1].input,
    ]);
  });

  it("aborts a claiming-page missing-attachment-bytes redispatch when host registration flaps A -> B -> A without an intermediate render", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const upload = deferred<void>();
    mocks.createChatMissingAttachmentRetry = upload.promise;
    const findHost = mocks.findById.getMockImplementation();
    const entryA = sandboxHostEntry(SANDBOX_HOST, null);
    const entryB = {
      ...entryA,
      websocketUrl: "wss://relay-b.invalid/attach",
    };
    mocks.findById.mockImplementation((hostId) =>
      hostId === SANDBOX_HOST ? entryA : (findHost?.(hostId) ?? null),
    );
    spyClaim(() => {
      settingsNeverAnswer();
    });
    mount();

    await waitForCreateChats(1);

    // Registration flaps A -> B -> A immediately before the re-upload settles (no rerender first).
    observeSandboxSetup([entryB], new Set());
    observeSandboxSetup([entryA], new Set());
    upload.resolve();
    await settleAsyncWork();

    expect(createChatCalls()).toHaveLength(1);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toMatchObject({ status: "uncertain" });
  });

  it.each(["current", "withdrawn settings", "lost answer"] as const)(
    "checks the first queued frame after its own observation boundary (%s)",
    async (outcome) => {
      const input = claimInput("chat");
      usePendingSandboxSendStore.getState().add(
        pendingSend({
          id: SEND_ID,
          observationRequestedAt: 2_000,
          dispatch: {
            input,
            status: "sending",
            delivery: {
              chatId: input.chatId,
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
              readySeconds: 24,
            },
          },
        }),
      );
      // Newer than the claim, older than the boundary written by dispatch.
      answerSandboxRows([rowIn("awake")], 3_000);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const issue = deferred<void>();
      const queued = vi.fn(() => issue.promise);
      mocks.beforeCreateIssue = queued;
      onTestFinished(() => issue.resolve());
      mount();
      await waitFor(() => {
        expect(queued).toHaveBeenCalledTimes(1);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch
            ?.blocker,
        ).toBe("host");
      });
      expect(createChatCalls()).toEqual([]);
      if (outcome === "withdrawn settings") mocks.settingsReady = false;
      if (outcome === "lost answer")
        mocks.createChatError = new HostRpcError({
          code: "RPC_ERROR",
          message: "Disconnected after issue",
          requestId: "issued",
          method: "epic.createChat",
          fatalDetails: null,
        });
      await act(async () => {
        issue.resolve();
        await issue.promise;
      });
      if (outcome === "current")
        await waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID].delivery,
          ).toMatchObject({
            chatId: input.chatId,
            hostId: SANDBOX_HOST,
          });
        });
      else
        await waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch
              ?.status,
          ).toBe("uncertain");
        });
      expect(createChatCalls().map((call) => call.input)).toEqual(
        outcome === "withdrawn settings" ? [] : [input],
      );
    },
  );

  async function pauseClaim(
    phase: "first frame" | "attachment retry" | "answer",
  ) {
    const input = await seedClaim("chat", "sending", SANDBOX_ID);
    const gate = Promise.withResolvers<void>();
    const queued = vi.fn(() => gate.promise);
    const run = vi.spyOn(pendingDispatch, "runPendingDispatch");
    onTestFinished(() => {
      gate.resolve();
      run.mockRestore();
    });
    if (phase === "first frame") mocks.beforeCreateIssue = queued;
    else if (phase === "attachment retry")
      mocks.createChatMissingAttachmentRetry = gate.promise;
    else mocks.createChatGate = gate.promise;
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    if (phase === "first frame") {
      await waitFor(() => expect(queued).toHaveBeenCalledTimes(1));
      expect(createChatCalls()).toEqual([]);
    } else await waitForCreateChats(1);

    const result = run.mock.results.at(-1);
    if (result?.type !== "return") throw new Error("Expected a dispatch run");
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      SEND_ID,
    );
    const raw = localStorage.getItem(key);
    if (raw === null) throw new Error("Expected a saved send");
    const stored = sendOf(raw);
    const { dispatch, observationRequestedAt } =
      usePendingSandboxSendStore.getState().sends[SEND_ID];
    if (dispatch?.status !== "sending" || observationRequestedAt === undefined)
      throw new Error("Expected a sending claim with an observation boundary");
    expect(stored.observationRequestedAt).toBe(observationRequestedAt);
    expect(stored.dispatch).toEqual(dispatch);
    return {
      input,
      key,
      stored,
      dispatch,
      observationRequestedAt,
      async loseReply() {
        await act(async () => {
          gate.reject(
            new HostRequestAbortedError({
              message: "Disconnected after issue",
              requestId: "issued",
              method: "epic.createChat",
              mayHaveDispatched: true,
            }),
          );
          await result.value;
        });
      },
      async release() {
        await act(async () => {
          gate.resolve();
          await result.value;
        });
      },
    };
  }

  it.each([
    ["first frame", "boundary"],
    ["first frame", "uncertain"],
    ["first frame", "delivery"],
    ["first frame", "input"],
    ["attachment retry", "boundary"],
    ["attachment retry", "uncertain"],
  ] as const)(
    "blocks the %s after a persisted-only change to %s without touching the replacement",
    async (phase, change) => {
      const held = await pauseClaim(phase);
      const { dispatch, stored, observationRequestedAt, key } = held;
      const replacement = { ...stored, dispatch, observationRequestedAt };
      switch (change) {
        case "boundary":
          replacement.observationRequestedAt += 1;
          break;
        case "uncertain":
          replacement.dispatch = { ...dispatch, status: "uncertain" };
          break;
        case "delivery":
          replacement.dispatch = {
            ...dispatch,
            delivery: { ...dispatch.delivery, sandboxId: "replacement" },
          };
          break;
        case "input":
          replacement.dispatch = {
            ...dispatch,
            input: { ...dispatch.input, title: "Another claim" },
          };
          break;
      }
      // Simulate another window's write before its storage event arrives.
      const bytes = JSON.stringify(replacement);
      localStorage.setItem(key, bytes);
      await held.release();
      expect(createChatCalls().map((call) => call.input)).toEqual(
        phase === "first frame" ? [] : [held.input],
      );
      expect(localStorage.getItem(key)).toBe(bytes);
    },
  );

  it("issues the saved frame once across a persisted blocker-only change", async () => {
    const held = await pauseClaim("first frame");
    const blocker = held.dispatch.blocker === "host" ? "none" : "host";
    localStorage.setItem(
      held.key,
      JSON.stringify({
        ...held.stored,
        dispatch: { ...held.dispatch, blocker },
      }),
    );
    await held.release();
    expect(createChatCalls().map((call) => call.input)).toEqual([held.input]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID].delivery,
    ).toEqual(held.dispatch.delivery);
  });

  it("preserves a newer sending boundary when the issued create loses its reply", async () => {
    const held = await pauseClaim("answer");
    const bytes = JSON.stringify({
      ...held.stored,
      observationRequestedAt: held.observationRequestedAt + 1,
    });
    localStorage.setItem(held.key, bytes);
    await held.loseReply();
    expect(createChatCalls().map((call) => call.input)).toEqual([held.input]);
    expect(localStorage.getItem(held.key)).toBe(bytes);
  });

  it("persists uncertainty when the current issued create loses its reply", async () => {
    const held = await pauseClaim("answer");
    await held.loseReply();
    expect(createChatCalls().map((call) => call.input)).toEqual([held.input]);
    const raw = localStorage.getItem(held.key);
    if (raw === null) throw new Error("Expected the saved claim");
    expect(sendOf(raw)).toMatchObject({
      observationRequestedAt: held.observationRequestedAt,
      dispatch: { status: "uncertain", input: held.input },
    });
  });

  it("records a real late acceptance after the persisted claim became uncertain", async () => {
    const held = await pauseClaim("answer");
    localStorage.setItem(
      held.key,
      JSON.stringify({
        ...held.stored,
        observationRequestedAt: held.observationRequestedAt + 1,
        dispatch: { ...held.dispatch, status: "uncertain" },
      }),
    );
    await held.release();
    expect(createChatCalls().map((call) => call.input)).toEqual([held.input]);
    const raw = localStorage.getItem(held.key);
    if (raw === null) throw new Error("Expected the saved receipt");
    expect(sendOf(raw)).toMatchObject({
      dispatch: null,
      delivery: held.dispatch.delivery,
    });
  });

  it("does not issue a legacy claimed create when a live negative settings receipt arrives while awaiting ownership.ready", async () => {
    const input = await seedClaim("chat", "sending", SANDBOX_ID);
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const preOwn = holdPendingSandboxSendOwnership(SEND_ID);
    onTestFinished(() => {
      preOwn.release();
    });
    const origThen = preOwn.ready.then.bind(preOwn.ready);
    const gate = deferred<void>();
    const thenSpy = vi
      .spyOn(preOwn.ready, "then")
      .mockImplementation(((
        onFulfilled: ((value: boolean) => unknown) | null | undefined,
        onRejected: ((reason: unknown) => unknown) | null | undefined,
      ) =>
        origThen(
          (granted: boolean) => gate.promise.then(() => onFulfilled?.(granted)),
          onRejected,
        )) as typeof preOwn.ready.then);
    onTestFinished(() => {
      thenSpy.mockRestore();
      gate.resolve();
    });

    mount();
    expect(createChatCalls()).toEqual([]);

    // Negative receipt lands in cache before ownership.ready resolves (no rerender yet).
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    mocks.settingsReady = false;
    thenSpy.mockRestore();
    gate.resolve();
    await settleAsyncWork();

    expect(createChatCalls()).toEqual([]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toMatchObject({ status: "sending", input });

    answerReadySettings();
    answerSandboxRows([rowIn("awake")], FRESH + 1);
    await waitForCreateChats(1);
    expect(createChatCalls()[0]?.input).toEqual(input);
  });

  it("aborts a legacy missing-attachment-bytes redispatch when a live negative settings receipt arrives during re-upload", async () => {
    await seedClaim("chat", "sending", SANDBOX_ID);
    const upload = deferred<void>();
    mocks.createChatMissingAttachmentRetry = upload.promise;
    answerSandboxRows([rowIn("awake")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);

    // Negative receipt arrives during attachment re-upload before redispatch.
    mocks.settingsStatus = {
      principal: { kind: "personal" },
      items: [{ kind: "variable", status: "failed" }],
    };
    mocks.settingsReady = false;
    upload.resolve();
    await settleAsyncWork();

    expect(createChatCalls()).toHaveLength(1);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toMatchObject({ status: "uncertain" });
  });

  it.each([
    "a new start after the claim",
    "a re-admission on the claiming page",
    "an outage on the claiming page",
  ] as const)(
    "holds a claiming-page claim on %s until that start's own settings answer",
    async (scenario) => {
      const baseRow = rowIn("awake");
      let nextRow = baseRow;
      seed(SEEDED);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const claims = spyClaim(() => {
        settingsNeverAnswer();
        if (scenario === "a new start after the claim") {
          nextRow = {
            ...baseRow,
            lastTransitionAt: baseRow.lastTransitionAt + 1,
          };
          recordSetupRead([nextRow], nextListRead());
          mocks.sandboxes = [nextRow];
        } else if (scenario === "a re-admission on the claiming page") {
          recordSetupRead([{ ...baseRow, phase: "starting" }], nextListRead());
          recordSetupRead([baseRow], nextListRead());
        } else {
          observeSandboxSetup([offlineSandboxHost(SANDBOX_HOST)], new Set());
          observeSandboxSetup(
            [sandboxHostEntry(SANDBOX_HOST, null)],
            new Set(),
          );
          recordSetupRead([baseRow], nextListRead());
        }
      });
      mount();

      await waitFor(() => {
        expect(claims).toHaveBeenCalledTimes(1);
        expect(
          screen.getByTestId("pending-sandbox-dispatch").textContent,
        ).toContain("Applying settings…");
      });
      await settleAsyncWork();
      expect(createChatCalls()).toEqual([]);

      answerReadySettings();
      answerSandboxRows([nextRow], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls().map((call) => call.input)).toEqual([
        claims.mock.calls[0]?.[1].input,
      ]);
    },
  );
  it("offers Retry only once the stored claim reads uncertain, so a click is never lost to a view that runs ahead", async () => {
    await seedClaim("chat", "sending", SANDBOX_ID);
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const state = usePendingSandboxSendStore.getState();
    const project = state.dispatchEvent;
    // Hold the store's projection, so it stays `sending` while the view
    // already reads the rested claim as uncertain.
    const held = vi
      .spyOn(state, "dispatchEvent")
      .mockImplementation(() => null);
    onTestFinished(() => held.mockRestore());
    mount();

    await waitFor(() => {
      expect(
        screen.getByTestId("pending-sandbox-dispatch").textContent,
      ).toContain("Couldn't confirm the bot was created.");
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
    ).toMatchObject({ status: "sending" });
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();

    const projections = [...held.mock.calls];
    held.mockRestore();
    act(() => {
      for (const call of projections) project(...call);
    });
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
    });
  });

  it.each(byKind(RESTING))(
    "wakes a %s sandbox when Retry replays an uncertain %s claim, and only then repeats its exact input",
    async (kind, state) => {
      const input = await seedClaim(kind, "uncertain", SANDBOX_ID);
      answerSandboxRows([rowIn(state)], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      fireEvent.click(retry);
      await waitFor(() => {
        expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
      });
      expect(createChatCalls()).toEqual([]);

      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
    },
  );

  it.each(KINDS)(
    "records a Retry chosen on an uncertain %s claim in a window that does not own it on the pending record, and replays nothing here",
    async (kind) => {
      await seedClaim(kind, "uncertain", SANDBOX_ID);
      answerSandboxRows([rowIn("awake")], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const restoreQueued = queueBehindForeignHolder();
      try {
        mount();
        const retry = await screen.findByTestId(
          "pending-sandbox-dispatch-retry",
        );
        expect(ownsPendingSandboxSend(SEND_ID)).toBe(false);
        const refetches = mocks.modelRefetches.length;

        fireEvent.click(retry);

        await waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest,
          ).toMatchObject({ userId: "user-1" });
        });
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.modelRefetches.length).toBe(refetches);
        expect(createChatCalls()).toEqual([]);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toMatchObject({ status: "uncertain" });
      } finally {
        restoreQueued();
      }
    },
  );

  /** The queued window records the Retry; nothing else happens here. */
  async function requestClaimedRetryFromNonOwner(): Promise<string> {
    const restoreQueued = queueBehindForeignHolder();
    try {
      mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      expect(ownsPendingSandboxSend(SEND_ID)).toBe(false);
      fireEvent.click(retry);
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest,
        ).toMatchObject({ userId: "user-1" });
      });
      const id =
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest?.id;
      if (id === undefined) throw new Error("the request was not recorded");
      return id;
    } finally {
      restoreQueued();
      cleanup();
    }
  }

  it.each(KINDS)(
    "hands a %s claim's recorded Retry to the owner after a reload: it acknowledges the request and repeats the exact saved input once",
    async (kind) => {
      const input = await seedClaim(kind, "uncertain", SANDBOX_ID);
      answerSandboxRows([rowIn("awake")], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const requestId = await requestClaimedRetryFromNonOwner();
      expect(createChatCalls()).toEqual([]);

      const handled: Array<string | undefined> = [];
      const unsubscribe = usePendingSandboxSendStore.subscribe((state) => {
        handled.push(state.sends[SEND_ID]?.retryHandledId);
      });
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        await reloadPendingSandboxStores();
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest
            ?.id,
        ).toBe(requestId);
        mount();

        await waitForCreateChats(1);
        expect(createChatCalls()[0]?.input).toEqual(input);
        expect(handled).toContain(requestId);
        expect(mocks.wake).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
        restoreLocks();
      }
    },
  );

  it.each(KINDS)(
    "acknowledges a recorded Retry that the owner refuses because the %s sandbox is gone, and gives the claim back instead of replaying it",
    async (kind) => {
      await seedClaim(kind, "uncertain", SANDBOX_ID);
      answerSandboxRows([rowIn("awake")], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      const requestId = await requestClaimedRetryFromNonOwner();

      const handled: Array<string | undefined> = [];
      const unsubscribe = usePendingSandboxSendStore.subscribe((state) => {
        handled.push(state.sends[SEND_ID]?.retryHandledId);
      });
      const restoreLocks = installImmediateExclusiveLocks();
      try {
        await reloadPendingSandboxStores();
        mocks.nullClientHosts.add(SANDBOX_HOST);
        answerSandboxRows([rowIn("destroyed")], FRESH + 1);
        mount();

        await waitForRelease();
        expect(handled).toContain(requestId);
        expectClaimReleased(kind);
        expect(createChatCalls()).toEqual([]);
      } finally {
        unsubscribe();
        restoreLocks();
      }
    },
  );

  it.each(KINDS)(
    "records no Retry on a %s claim from another account, and none on a settled or missing send",
    async (kind) => {
      await seedClaim(kind, "uncertain", SANDBOX_ID);
      useAuthStore.getState().setSignedOut();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "V" },
          [],
        );

      expect(
        usePendingSandboxSendStore.getState().requestDispatchRetry(SEND_ID),
      ).toBeNull();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest,
      ).toBeUndefined();

      userSignedIn();
      expect(
        usePendingSandboxSendStore.getState().requestDispatchRetry("missing"),
      ).toBeNull();
      // A settled record is no claim to replay.
      usePendingSandboxSendStore.setState((state) => ({
        sends: {
          ...state.sends,
          [SEND_ID]: {
            ...state.sends[SEND_ID],
            dispatch: null,
            delivery: {
              chatId: "chat-1",
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
              readySeconds: 24,
            },
          },
        },
      }));
      expect(
        usePendingSandboxSendStore.getState().requestDispatchRetry(SEND_ID),
      ).toBeNull();
    },
  );

  it.each(KINDS)(
    "keeps a recorded %s Retry when a stale window later writes the claim's progress",
    async (kind) => {
      const input = await seedClaim(kind, "sending", SANDBOX_ID);
      // Another window writes the shared Retry register without delivering a
      // storage event to this window.
      const requestId = requestPendingDispatchRetry({
        id: SEND_ID,
        userId: "user-1",
        chatId: input.chatId,
        hostId: input.hostId,
      });
      if (requestId === null) throw new Error("the request was not recorded");
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest,
      ).toBeUndefined();

      // A window holding the older record persists its own progress afterwards.
      const saved =
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch ?? null;
      if (saved === null) throw new Error("the claim was not saved");
      usePendingSandboxSendStore
        .getState()
        .markDispatchUncertain(SEND_ID, saved);
      await reloadPendingSandboxStores();

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.retryRequest?.id,
      ).toBe(requestId);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toMatchObject({ status: "uncertain" });
    },
  );

  /** Retry on an uncertain claim whose sandbox rests: the owner starts one wake we hold open. */
  async function startClaimedWake(kind: Kind): Promise<{
    readonly input: PendingSandboxSendDispatch["input"];
    readonly wake: Deferred<SandboxWakeOutcome | null>;
  }> {
    const input = await seedClaim(kind, "uncertain", SANDBOX_ID);
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const wake = deferred<SandboxWakeOutcome | null>();
    mocks.wake.mockReturnValue(wake.promise);
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledTimes(1);
    });
    return { input, wake };
  }

  it.each(KINDS)(
    "latches the wake remedy when the %s claim's own wake fails",
    async (kind) => {
      const { wake } = await startClaimedWake(kind);

      await act(async () => {
        wake.resolve(null);
        await wake.promise;
      });

      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
        ).toMatchObject({ blocker: "wake" });
      });
    },
  );

  it.each(KINDS)(
    "ignores a %s claim's wake failure whose boundary a later request superseded: no wake remedy, and fresh work continues",
    async (kind) => {
      const { input, wake } = await startClaimedWake(kind);
      // A later accepted request moves the observation boundary on.
      const superseding = Date.now() + 60_000;
      usePendingSandboxSendStore.setState((state) => ({
        sends: {
          ...state.sends,
          [SEND_ID]: {
            ...state.sends[SEND_ID],
            observationRequestedAt: superseding,
          },
        },
      }));

      await act(async () => {
        wake.resolve(null);
        await wake.promise;
      });

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).not.toMatchObject({ blocker: "wake" });
      expect(screen.queryByText("Couldn't resume this sandbox.")).toBeNull();

      // A row sent after the newer boundary lets the newer work go on.
      mocks.listReadSentAt = superseding + 1;
      answerSandboxRows([rowIn("awake")], FRESH + 1);
      await waitForCreateChats(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
    },
  );

  it.each(KINDS)(
    "issues the newer request's own wake on Retry when a superseded %s wake fails and a fresh read still shows the sandbox resting",
    async (kind) => {
      const { input, wake } = await startClaimedWake(kind);
      const superseding = Date.now() + 60_000;
      usePendingSandboxSendStore.setState((state) => ({
        sends: {
          ...state.sends,
          [SEND_ID]: {
            ...state.sends[SEND_ID],
            observationRequestedAt: superseding,
          },
        },
      }));
      const second = deferred<{ readonly kind: "awake" } | null>();
      mocks.wake.mockReturnValue(second.promise);

      await act(async () => {
        wake.resolve(null);
        await wake.promise;
      });
      // A read sent after the newer boundary: still resting. Nothing wakes
      // it on its own; the person's Retry does.
      mocks.listReadSentAt = superseding + 1;
      answerSandboxRows([rowIn("suspended")], FRESH + 1);
      fireEvent.click(
        await screen.findByTestId("pending-sandbox-dispatch-retry"),
      );

      // The old flag must not hold the newer intent's wake back.
      await waitFor(() => {
        expect(mocks.wake).toHaveBeenCalledTimes(2);
      });
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).not.toMatchObject({ blocker: "wake" });

      await act(async () => {
        second.resolve({ kind: "awake" });
        await second.promise;
      });
      mocks.listReadSentAt = superseding + 2;
      answerSandboxRows([rowIn("awake")], FRESH + 2);
      await waitForCreateChats(1);
      expect(createChatCalls()).toHaveLength(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
      expect(mocks.wake).toHaveBeenCalledTimes(2);
    },
  );

  const NO_ROOM =
    "No room to start this sandbox right now. Its files are safe.";
  const NOT_SENT = "Couldn't resume this sandbox.";

  /**
   * Retry wakes the resting sandbox of an uncertain claim, and that wake
   * fails; answers the dispatch line once the wake remedy is latched.
   */
  async function failClaimedWake(
    row: SandboxSummary,
    failureCode: string | undefined,
  ): Promise<HTMLElement> {
    await seedClaim("chat", "uncertain", SANDBOX_ID);
    answerSandboxRows([row], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.wake.mockResolvedValue({
      kind: "failed",
      detail: "the wake failed",
      ...(failureCode === undefined ? {} : { failureCode }),
    });
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toMatchObject({ blocker: "wake" });
    });
    return screen.getByTestId("pending-sandbox-dispatch");
  }

  it.each([
    ["stopped", "start:firecracker-node-slot-unavailable"],
    ["suspended", "resume:firecracker-node-slot-unavailable"],
  ] as const)(
    "says there is no room when the claim's own wake of a %s sandbox is refused with %s",
    async (state, code) => {
      const line = await failClaimedWake(
        { ...rowIn(state), failureCode: code },
        code,
      );

      expect(within(line).getByText(NO_ROOM)).toBeTruthy();
      expect(within(line).queryByText(NOT_SENT)).toBeNull();
    },
  );

  it.each(["start:provider-error", undefined])(
    "keeps Couldn't resume when the claim's own wake fails with failure code %s",
    async (code) => {
      const line = await failClaimedWake(
        { ...rowIn("stopped"), failureCode: code ?? null },
        code,
      );

      expect(within(line).getByText(NOT_SENT)).toBeTruthy();
      expect(within(line).queryByText(NO_ROOM)).toBeNull();
    },
  );

  it("keeps Couldn't resume when only the row still carries an earlier no-room code", async () => {
    const line = await failClaimedWake(
      {
        ...rowIn("stopped"),
        failureCode: "start:firecracker-node-slot-unavailable",
      },
      undefined,
    );

    expect(within(line).getByText(NOT_SENT)).toBeTruthy();
    expect(within(line).queryByText(NO_ROOM)).toBeNull();
  });

  const NO_ROOM_CODE = "start:firecracker-node-slot-unavailable";

  it("keeps the no-room sentence on a staged send's line when another window writes its stage", async () => {
    // The staged run wakes the stopped sandbox itself; the refusal reaches the
    // stage through its own wake outcome.
    seed({
      ...SEEDED,
      target: START_TARGET,
      phase: "creating",
      created: false,
    });
    mocks.wake.mockResolvedValue({
      kind: "failed",
      detail: "the wake failed",
      failureCode: NO_ROOM_CODE,
    });
    answerSandboxRows(
      [{ ...rowIn("stopped"), failureCode: NO_ROOM_CODE }],
      FRESH,
    );
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
        kind: "failed",
        code: "wake",
      });
    });
    expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
    expect(
      within(await screen.findByTestId("sandbox-setup-line-toggle")).getByText(
        NO_ROOM,
      ),
    ).toBeTruthy();
    const before = readStagedSandbox(SURFACE)?.failure;

    // Another window's write to the stage's record reaches this window as a
    // `storage` event, which rehydrates the store.
    const prefix = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      "",
    );
    const recordKey = Object.keys(localStorage).find((key) =>
      key.startsWith(prefix),
    );
    if (recordKey === undefined) throw new Error("the stage was not persisted");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: recordKey,
          newValue: localStorage.getItem(recordKey),
        }),
      );
    });

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure).not.toBe(before);
    });
    expect(readStagedSandbox(SURFACE)?.failure).toEqual(before);
    expect(
      within(screen.getByTestId("sandbox-setup-line-toggle")).getByText(
        NO_ROOM,
      ),
    ).toBeTruthy();
  });

  it("says there is no room from the stored claim alone, as a reload or a second window reads it", async () => {
    await seedClaim("chat", "uncertain", SANDBOX_ID);
    usePendingSandboxSendStore.setState((state) => {
      const send = state.sends[SEND_ID];
      const claim = send.dispatch ?? null;
      if (claim === null) throw new Error("the claim was not saved");
      return {
        sends: {
          ...state.sends,
          [SEND_ID]: {
            ...send,
            dispatch: {
              ...claim,
              blocker: "wake",
              wakeFailureCode: NO_ROOM_CODE,
            },
          },
        },
      };
    });
    await reloadPendingSandboxStores();
    answerSandboxRows(
      [{ ...rowIn("stopped"), failureCode: NO_ROOM_CODE }],
      FRESH,
    );
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const line = await screen.findByTestId("pending-sandbox-dispatch");
    expect(within(line).getByText(NO_ROOM)).toBeTruthy();
    expect(within(line).queryByText(NOT_SENT)).toBeNull();
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  const storedClaim = () =>
    usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch;

  it.each([{ guestConfigured: null }, { phase: null }])(
    "keeps a claimed message when the guest never reports %j and returns it on confirmed destruction",
    async (missing) => {
      const input = await seedClaim("chat", "sending", SANDBOX_ID);
      answerHost(SANDBOX_HOST, CODEX_READY);
      answerSandboxRows([{ ...rowIn("awake"), ...missing }], FRESH);
      mount();
      await settleAsyncWork();
      expect(storedClaim()).toMatchObject({ input });
      expect(createChatCalls()).toEqual([]);
      expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      answerSandboxRows([rowIn("destroyed")], FRESH + 1);
      await waitForRelease();
      expectClaimReleased("chat");
    },
  );

  it("withholds stale setup remedies until a new matching read, then replays the same claim once settings are ready", async () => {
    const input = await seedClaim("chat", "sending", SANDBOX_ID);
    const answer = setupAnswers();
    observeSandboxSetup([offlineSandboxHost(SANDBOX_HOST)], new Set());
    answerHost(SANDBOX_HOST, CODEX_READY);
    await answer({ ...rowIn("awake"), guestConfigured: false }, FRESH);
    mount();
    const line = await screen.findByTestId("pending-sandbox-dispatch");
    await settleAsyncWork();
    expect(storedClaim()).toMatchObject({ input });
    expect(line.textContent).toContain("Waiting for the sandbox");
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
    await answer({ ...rowIn("awake"), guestConfigured: true }, FRESH + 1);
    act(() =>
      observeSandboxSetup([sandboxHostEntry(SANDBOX_HOST, null)], new Set()),
    );
    await settleAsyncWork();
    expect(line.textContent).toContain("Waiting for the sandbox");
    await answer({ ...rowIn("awake"), guestConfigured: null }, FRESH + 2);
    expect(createChatCalls()).toEqual([]);
    await answer(rowOn("awake"), FRESH + 3);
    expect(createChatCalls()).toEqual([]);
    expect(storedClaim()).toMatchObject({ input });
    mocks.settingsStatus = undefined;
    mocks.settingsReady = true;
    await answer({ ...rowIn("awake"), guestConfigured: true }, FRESH + 4);
    expect(createChatCalls()).toEqual([]);
    mocks.settingsStatus = { principal: { kind: "personal" }, items: [] };
    mocks.settingsReady = false;
    await answer({ ...rowIn("awake"), guestConfigured: true }, FRESH + 5);
    expect(createChatCalls()).toEqual([]);
    mocks.settingsStatus = READY_SETTINGS_STATUS;
    mocks.settingsReady = true;
    await answer({ ...rowIn("awake"), guestConfigured: true }, FRESH + 6);
    await waitForCreateChats(1);
    await answer({ ...rowIn("awake"), guestConfigured: true }, FRESH + 7);
    expect(createChatCalls().map((call) => call.input)).toEqual([input]);
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("records the wake's failure code with the wake blocker, and a later failure without one removes it", async () => {
    await failClaimedWake(
      { ...rowIn("stopped"), failureCode: NO_ROOM_CODE },
      NO_ROOM_CODE,
    );
    expect(storedClaim()).toMatchObject({
      blocker: "wake",
      wakeFailureCode: NO_ROOM_CODE,
    });

    mocks.wake.mockResolvedValue({ kind: "failed", detail: "the wake failed" });
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledTimes(2);
      expect(storedClaim()).toMatchObject({ blocker: "wake" });
      expect(storedClaim()).not.toHaveProperty("wakeFailureCode");
    });
  });

  it("holds a claimed send on 'Wake cancelled' after its queued wait is cancelled, keeps it through settings loading and a ready Awake, and wakes again only on Retry", async () => {
    await seedClaim("chat", "uncertain", SANDBOX_ID);
    const queued: SandboxSummary = {
      ...rowIn("suspended"),
      state: "resuming",
      wakeOperationId: "operation-queued",
      capacityWaitSupported: true,
      capacityWait: { operationId: "operation-queued", since: Date.now() },
    };
    answerSandboxRows([rowIn("suspended")], FRESH);
    answerHost(SANDBOX_HOST, CODEX_READY);
    // The cancellation's answer is held until the list has shown the queue and
    // then a fresh resting row.
    const cancelled = deferred<SandboxWakeOutcome | null>();
    mocks.wake.mockReturnValueOnce(cancelled.promise);
    mount();
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await waitFor(() => expect(mocks.wake).toHaveBeenCalledTimes(1));

    answerSandboxRows([queued], FRESH);
    await settleAsyncWork();
    answerSandboxRows([rowIn("suspended")], FRESH);
    await settleAsyncWork();
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(storedClaim()).not.toMatchObject({ blocker: "wake" });

    await act(async () => {
      cancelled.resolve({ kind: "stopped", detail: "capacity-wait-cancelled" });
      await cancelled.promise;
    });
    await settleAsyncWork();

    await waitFor(() =>
      expect(storedClaim()).toMatchObject({
        blocker: "wake",
        wakeFailureCode: "capacity-wait-cancelled",
      }),
    );
    const line = screen.getByTestId("pending-sandbox-dispatch");
    expect(within(line).getByText("Wake cancelled")).toBeTruthy();
    expect(mocks.wake).toHaveBeenCalledTimes(1);

    // Settings loading, then a ready Awake: the message stays held, unasked.
    answerSandboxRows([{ ...rowIn("awake"), guestConfigured: false }], FRESH);
    await settleAsyncWork();
    expect(storedClaim()).toMatchObject({ blocker: "wake" });
    answerSandboxRows([{ ...rowIn("awake"), guestConfigured: true }], FRESH);
    await settleAsyncWork();
    expect(storedClaim()).toMatchObject({
      blocker: "wake",
      wakeFailureCode: "capacity-wait-cancelled",
    });
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(mocks.runSandboxVerb).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]?.text).toBe(
      "fix the login bug",
    );
    expect(screen.getByText("fix the login bug")).toBeTruthy();

    // Only the person's Retry wakes again: through the real wake, over a
    // recording lifecycle route, on a resting row that supports waiting.
    answerSandboxRows([rowIn("suspended")], FRESH);
    mocks.realWake = true;
    mocks.capacityWaitSupported = true;
    mocks.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [{ ...rowIn("suspended"), capacityWaitSupported: true }],
      },
    });
    mocks.runSandboxVerb.mockReturnValue(new Promise<never>(() => undefined));
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    await waitFor(() => expect(mocks.runSandboxVerb).toHaveBeenCalledTimes(1));
    expect(mocks.runSandboxVerb).toHaveBeenCalledWith(
      SANDBOX_ID,
      "resume",
      expect.objectContaining({ waitForCapacity: true }),
      expect.any(Number),
    );
    expect(mocks.wake).toHaveBeenCalledTimes(1);
  });

  it("drops the recorded failure code once the blocker is no longer wake", async () => {
    await failClaimedWake(
      { ...rowIn("stopped"), failureCode: NO_ROOM_CODE },
      NO_ROOM_CODE,
    );
    expect(storedClaim()).toMatchObject({ wakeFailureCode: NO_ROOM_CODE });

    // Retry starts a wake that stays open, so the blocker leaves `wake`.
    mocks.wake.mockReturnValue(deferred<SandboxWakeOutcome | null>().promise);
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledTimes(2);
      expect(storedClaim()).not.toMatchObject({ blocker: "wake" });
    });
    expect(storedClaim()).not.toHaveProperty("wakeFailureCode");
  });

  it("records no failure code for a wake failure whose request a later one superseded", async () => {
    const { wake } = await startClaimedWake("chat");
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [SEND_ID]: {
          ...state.sends[SEND_ID],
          observationRequestedAt: Date.now() + 60_000,
        },
      },
    }));

    await act(async () => {
      wake.resolve({
        kind: "failed",
        detail: "the wake failed",
        failureCode: NO_ROOM_CODE,
      });
      await wake.promise;
    });

    expect(storedClaim()).not.toHaveProperty("wakeFailureCode");
    expect(storedClaim()).not.toMatchObject({ blocker: "wake" });
  });

  /** A different claim now holds the record; the captured one belongs to an older request. */
  async function seedCurrentClaimOther(kind: Kind): Promise<{
    readonly captured: PendingSandboxSendDispatch;
    readonly current: PendingSandboxSendDispatch;
  }> {
    const input = await seedClaim(kind, "sending", SANDBOX_ID);
    const captured: PendingSandboxSendDispatch = {
      input,
      status: "sending",
      delivery: {
        chatId: input.chatId,
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      },
    };
    const current: PendingSandboxSendDispatch = {
      ...captured,
      input: { ...input, chatId: `other-${kind}-chat-id` },
      delivery: {
        chatId: `other-${kind}-chat-id`,
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      },
    };
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [SEND_ID]: { ...state.sends[SEND_ID], dispatch: current },
      },
    }));
    return { captured, current };
  }

  it.each(KINDS)(
    "a stale transport failure of a captured %s claim leaves the current claim as it is",
    async (kind) => {
      const { captured, current } = await seedCurrentClaimOther(kind);

      usePendingSandboxSendStore
        .getState()
        .markDispatchUncertain(SEND_ID, captured);

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toEqual(current);
    },
  );

  it.each(KINDS)(
    "a stale refusal of a captured %s claim keeps the current claim",
    async (kind) => {
      const { captured, current } = await seedCurrentClaimOther(kind);

      usePendingSandboxSendStore.getState().refuseDispatch(SEND_ID, captured);

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toEqual(current);
    },
  );

  it.each(KINDS)(
    "a transport failure and a refusal of the current %s claim still apply",
    async (kind) => {
      const { current } = await seedCurrentClaimOther(kind);

      usePendingSandboxSendStore
        .getState()
        .markDispatchUncertain(SEND_ID, current);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toMatchObject({ status: "uncertain" });

      usePendingSandboxSendStore.getState().refuseDispatch(SEND_ID, current);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
      ).toBeNull();
    },
  );

  it.each(byKind(GONE))(
    "resolves a sending %s claim into a closed Draft or an ended fork when its sandbox is %s, with no client to send on",
    async (kind, state) => {
      await seedClaim(kind, "sending", SANDBOX_ID);
      mocks.nullClientHosts.add(SANDBOX_HOST);
      answerSandboxRows(rowsFor(state), FRESH);
      mount();

      await waitForRelease();
      expectClaimReleased(kind);
    },
  );

  it.each(KINDS)(
    "resolves an uncertain %s claim into a closed Draft or an ended fork once its sandbox is destroyed",
    async (kind) => {
      await seedClaim(kind, "uncertain", SANDBOX_ID);
      mocks.nullClientHosts.add(SANDBOX_HOST);
      answerSandboxRows([rowIn("destroyed")], FRESH);
      mount();

      await waitForRelease();
      expectClaimReleased(kind);
    },
  );

  it.each(
    byKind([
      "no row",
      "a stale suspended row",
      "a stale destroyed row",
    ] as const),
  )(
    "keeps a saved %s claim untouched while the list shows %s, and replays it once only on the first fresh awake row",
    async (kind, staleProjection) => {
      const input = await seedClaim(kind, "sending", SANDBOX_ID);
      answerSandboxRows(
        staleProjection === "no row"
          ? []
          : [
              rowIn(
                staleProjection === "a stale suspended row"
                  ? "suspended"
                  : "destroyed",
              ),
            ],
        0,
      );
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      await act(async () => {
        await Promise.resolve();
      });

      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      const sends = usePendingSandboxSendStore.getState().sends;
      expect(sends[SEND_ID].dispatch).toMatchObject({ input });

      answerSandboxRows([rowIn("awake")], FRESH);
      await waitForCreateChats(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
      expect(mocks.wake).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["an awake row", [rowIn("awake")], FRESH],
    ["a list not read since mount", [], 0],
  ] as const)(
    "turns a claim with no client and %s into an uncertain claim with Retry, never a release, and sends only on an explicit Retry once the client is back",
    async (_label, rows, readAt) => {
      const input = await seedClaim("chat", "sending", SANDBOX_ID);
      mocks.nullClientHosts.add(SANDBOX_HOST);
      answerSandboxRows([...rows], readAt);
      const view = mount();
      await screen.findByTestId("pending-sandbox-dispatch-retry");

      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      // The view projects the missing client at once; the owner records it next.
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
        ).toMatchObject({ input, status: "uncertain" });
      });
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(useNewConversationModalOpenStore.getState().request).toBeNull();

      view.unmount();
      mocks.nullClientHosts.clear();
      answerSandboxRows([rowIn("awake")], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      expect(createChatCalls()).toEqual([]);
      fireEvent.click(retry);
      await waitForCreateChats(1);
      expect(createChatCalls()[0]?.input).toEqual(input);
    },
  );

  it.each(
    KINDS.flatMap((kind) =>
      [
        { label: "frozen", row: { frozen: true }, remedy: /credits/i },
        {
          label: "unconfigured",
          row: { guestConfigured: false },
          remedy: /settings didn.t apply/i,
        },
      ].map((variant) => [kind, variant.label, variant] as const),
    ),
  )(
    "keeps a %s claim on a %s awake sandbox with its remedy and Retry, and wakes and sends nothing",
    async (kind, _label, variant) => {
      const input = await seedClaim(kind, "sending", SANDBOX_ID);
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            environmentId: PERSONAL_ENVIRONMENT_ID,
            ...variant.row,
          }),
        ],
        FRESH,
      );
      mocks.nullClientHosts.add(SANDBOX_HOST);
      mount();
      await screen.findByTestId("pending-sandbox-dispatch-retry");

      expect(screen.getByTestId("pending-sandbox-sends").textContent).toMatch(
        variant.remedy,
      );
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(createChatCalls()).toEqual([]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
      ).toMatchObject({ input, status: "sending" });
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    },
  );

  it.each(
    byKind([
      ["an empty sandbox id", "", []],
      ["another host's awake row", SANDBOX_ID, [rowOn("awake")]],
      ["another host's destroyed row", SANDBOX_ID, [rowOn("destroyed")]],
    ] as const),
  )(
    "keeps a saved %s claim, sending and releasing nothing, when its sandbox is identified by %s",
    async (kind, [, sandboxId, rows]) => {
      const input = await seedClaim(kind, "sending", sandboxId);
      answerSandboxRows([...rows], FRESH);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      await act(async () => {
        await Promise.resolve();
      });

      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
      ).toMatchObject({ input });
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    },
  );

  describe("when the account changes", () => {
    function switchToOtherAccount(): void {
      act(() => {
        useAuthStore.getState().setSignedOut();
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-2", userName: "V", email: "v@example.com" },
            { userId: "user-2", username: "V" },
            [],
          );
      });
    }

    it.each(KINDS)(
      "lets only the owner of a %s claim wake its resting sandbox, and only by Retry",
      async (kind) => {
        const input = await seedClaim(kind, "sending", SANDBOX_ID);
        answerSandboxRows([rowIn("suspended")], FRESH);
        answerHost(SANDBOX_HOST, CODEX_READY);
        switchToOtherAccount();
        const view = mount();
        await act(async () => {
          await Promise.resolve();
        });

        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
        expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();

        view.unmount();
        act(() => {
          useAuthStore.getState().setSignedOut();
        });
        userSignedIn();
        mount();
        const retry = await screen.findByTestId(
          "pending-sandbox-dispatch-retry",
        );
        await waitFor(() => {
          expect(
            usePendingSandboxSendStore.getState().sends[SEND_ID]?.dispatch,
          ).toMatchObject({ status: "uncertain" });
        });
        expect(mocks.wake).not.toHaveBeenCalled();
        fireEvent.click(retry);
        await waitFor(() => {
          expect(mocks.wake).toHaveBeenCalledWith(SANDBOX_HOST, "send");
        });
        expect(createChatCalls()).toEqual([]);
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
        ).toMatchObject({ input });
      },
    );

    it.each(KINDS)(
      "lets another account's fresh list missing the sandbox release nothing, and releases the %s claim to its owner when they return",
      async (kind) => {
        await seedClaim(kind, "sending", SANDBOX_ID);
        mocks.nullClientHosts.add(SANDBOX_HOST);
        answerSandboxRows([], FRESH);
        switchToOtherAccount();
        const view = mount();
        await act(async () => {
          await Promise.resolve();
        });

        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
        ).not.toBeNull();
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
        expect(useLandingDraftStore.getState().drafts).toEqual([]);

        view.unmount();
        act(() => {
          useAuthStore.getState().setSignedOut();
        });
        userSignedIn();
        answerSandboxRows([], FRESH + 1);
        mount();
        await waitForRelease();
        expectClaimReleased(kind);
      },
    );

    it.each(KINDS)(
      "gives a %s claim back for its owner only, never from another account's window",
      async (kind) => {
        await seedClaim(kind, "sending", SANDBOX_ID);
        mocks.nullClientHosts.add(SANDBOX_HOST);
        answerSandboxRows([rowIn("destroyed")], FRESH);
        switchToOtherAccount();
        mount();
        await act(async () => {
          await Promise.resolve();
        });

        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
        ).not.toBeNull();
        expect(useNewConversationModalOpenStore.getState().request).toBeNull();
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "epic-1"
          ],
        ).toBeUndefined();
      },
    );

    it.each(KINDS)(
      "keeps an uncertain %s claim on a live awake host as it was: no withdrawal, no new create until Retry",
      async (kind) => {
        await seedClaim(kind, "uncertain", SANDBOX_ID);
        answerSandboxRows([rowIn("awake")], FRESH);
        answerHost(SANDBOX_HOST, CODEX_READY);
        mount();

        const line = await screen.findByTestId("pending-sandbox-dispatch");
        expect(line.textContent).toContain(UNCERTAIN_LINE);
        answerSandboxRows([rowIn("awake")], FRESH + 1);
        expect(createChatCalls()).toEqual([]);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(
          usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
        ).toMatchObject({ status: "uncertain" });
        expect(useNewConversationModalOpenStore.getState().request).toBeNull();
      },
    );
  });
});

describe("a task deleted while its message waits on a sandbox", () => {
  const KINDS = ["chat", "fork"] as const;
  const STATES = ["waiting", "sending", "uncertain"] as const;
  type Kind = (typeof KINDS)[number];
  type State = (typeof STATES)[number];
  /** A create the test holds open; released after each case so none outlives its page. */
  let heldCreate: Deferred<CreateChatResponseV12> | null = null;
  afterEach(async () => {
    const held = heldCreate;
    heldCreate = null;
    if (held !== null) await resolvePendingCreate(held);
  });
  const cases = KINDS.flatMap((kind) =>
    STATES.map((state) => [kind, state] as const),
  );

  function chatInput(kind: Kind): PendingSandboxSendDispatch["input"] {
    const common = {
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      parentId: null,
      chatId: `saved-${kind}-chat-id`,
      workspaceMode: "folderless" as const,
      worktreeIntent: null,
      settings: PICKED_SETTINGS,
    };
    if (kind === "fork") {
      return {
        ...common,
        title: FORK_REQUEST.title,
        initialMessage: null,
        forkSource: FORK_REQUEST.forkSource,
      };
    }
    return {
      ...common,
      title: "",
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
  }

  /** Leaves the send in `state` on a mounted page; a sending claim holds its create open. */
  async function arrange(
    kind: Kind,
    state: State,
  ): Promise<Deferred<CreateChatResponseV12> | null> {
    if (state === "waiting") {
      seed({
        ...SEEDED,
        send: kind === "fork" ? { request: FORK_REQUEST } : {},
      });
      mount();
      await screen.findByTestId("pending-sandbox-sends");
      return null;
    }
    const input = chatInput(kind);
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: SEND_ID,
        request:
          kind === "fork"
            ? FORK_REQUEST
            : { kind: "chat", parentId: null, placement: null },
        dispatch: {
          input,
          status: state === "sending" ? "sending" : "uncertain",
          delivery: {
            chatId: input.chatId,
            hostId: SANDBOX_HOST,
            sandboxId: SANDBOX_ID,
            readySeconds: 24,
          },
        },
      }),
    );
    await reloadPendingSandboxStores();
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
        }),
      ],
      Date.now() + 60_000,
    );
    answerHost(SANDBOX_HOST, CODEX_READY);
    if (state === "uncertain") {
      mount();
      await screen.findByTestId("pending-sandbox-dispatch-retry");
      return null;
    }
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    heldCreate = create;
    mount();
    await waitForCreateChats(1);
    return create;
  }

  function loseEpic(epicIds: string[], userId: string | null): void {
    act(() => {
      tabCommandCoordinator.handleEpicAccessLoss(epicIds, userId);
    });
  }

  function expectRecoveredDraftOnly(kind: Kind): void {
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(mocks.openTile).not.toHaveBeenCalled();
    const { drafts } = useLandingDraftStore.getState();
    if (kind === "chat") {
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        content: MESSAGE_CONTENT,
        closed: true,
      });
    } else {
      expect(drafts).toEqual([]);
    }
  }

  it("shows the already recovered draft after a task is deleted during Stop", async () => {
    const restoreLocks = installImmediateExclusiveLocks();
    onTestFinished(restoreLocks);
    const answer = deferred<SandboxVerbOutcome>();
    mocks.verbAnswer = answer.promise;
    seed({ ...SEEDED, elapsedSeconds: 120 });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    mount();
    await screen.findByTestId("sandbox-setup-line");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "settings", code: "SBX-0520" },
      });
    });
    fireEvent.click(await screen.findByTestId("sandbox-setup-stop"));
    await waitFor(() => {
      expect(mocks.stopSandbox).toHaveBeenCalledWith("stop");
    });

    loseEpic(["epic-1"], "user-1");
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const [recoveredDraft] = useLandingDraftStore.getState().drafts;
    expect(recoveredDraft).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      closed: true,
    });
    const recoveryDraftId = recoveredDraft.id;
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();

    cleanup();
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>,
    );
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "stopped",
        }),
      ],
      Date.now() + 60_000,
    );

    await act(async () => {
      answer.resolve({ kind: "settled", state: "stopped" });
      await answer.promise;
    });
    await waitFor(() => {
      expect(toastSpies.show).toHaveBeenCalled();
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0]?.id).toBe(recoveryDraftId);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(createChatCalls()).toEqual([]);

    const toastCall = toastSpies.show.mock.calls.at(-1);
    if (toastCall === undefined) throw new Error("Expected stopped-send toast");
    const [toastContent, toastOptions] = toastCall;
    expect(toastOptions?.duration).toBe(Infinity);
    const toastView = render(toastContent);
    expect(toastView.container.textContent).toContain(
      "Stopped api-refactor. Your message wasn't sent. It's saved in your drafts.",
    );
    fireEvent.click(
      within(toastView.container).getByRole("button", { name: "Open draft" }),
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(recoveryDraftId);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it.each(cases)(
    "recovers a %s send that is %s into a closed Draft or an ended fork when its original account loses the task",
    async (kind, state) => {
      await arrange(kind, state);
      loseEpic(["epic-1"], "user-1");

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expectRecoveredDraftOnly(kind);
    },
  );

  it.each(cases)(
    "leaves a %s send that is %s alone when another account loses the task",
    async (kind, state) => {
      await arrange(kind, state);
      loseEpic(["epic-1"], "user-2");

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    },
  );

  it.each(cases)(
    "leaves a %s send that is %s alone when a different task is lost",
    async (kind, state) => {
      await arrange(kind, state);
      loseEpic(["epic-2"], "user-1");

      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toBeDefined();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    },
  );

  it.each(KINDS)(
    "recovers a stale unclaimed %s send whose stored record already holds a dispatch claim, with no event and no create",
    async (kind) => {
      seed({
        ...SEEDED,
        send: kind === "fork" ? { request: FORK_REQUEST } : {},
      });
      // Another window claimed it: the record key changes, no storage event fires.
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.pendingSandboxSend),
        SEND_ID,
      );
      const raw = localStorage.getItem(key);
      if (raw === null) throw new Error("expected the persisted send");
      const input = chatInput(kind);
      localStorage.setItem(
        key,
        JSON.stringify({
          ...sendOf(raw),
          dispatch: {
            input,
            status: "sending",
            delivery: {
              chatId: input.chatId,
              hostId: SANDBOX_HOST,
              sandboxId: SANDBOX_ID,
              readySeconds: 24,
            },
          },
        }),
      );

      loseEpic(["epic-1"], "user-1");

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      expectSendRecovered(kind);
    },
  );

  it.each(KINDS)(
    "does not resurrect a %s send when the host accepts its create after the task was lost",
    async (kind) => {
      const create = await arrange(kind, "sending");
      loseEpic(["epic-1"], "user-1");
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      const draftsBefore = useLandingDraftStore.getState().drafts;

      await act(async () => {
        create?.resolve({ chatId: `saved-${kind}-chat-id` });
        await create?.promise;
      });

      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(useLandingDraftStore.getState().drafts).toEqual(draftsBefore);
      expect(createChatCalls()).toHaveLength(1);
    },
  );
});

describe("Stop while the sandbox boots", () => {
  let restoreLocks: () => void = () => undefined;
  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(() => {
    restoreLocks();
  });

  it.each([
    ["creating", ["creating"]],
    ["starting", ["starting"]],
    ["resuming", ["resuming"]],
    ["not yet listed", []],
  ] as const)(
    "offers no Stop while the row is %s, and offers it once the run sees the row awake",
    async (_label, states) => {
      seed({ ...SEEDED, phase: "creating", elapsedSeconds: 7 });
      answerSandboxRows(
        states.map((state) =>
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state,
          }),
        ),
        Date.now() + 60_000,
      );
      mount();

      const line = await screen.findByTestId("sandbox-setup-line");
      expect(line.textContent).toContain("Starting sandbox");
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();

      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            guestConfigured: true,
            phase: "ready",
          }),
        ],
        Date.now() + 120_000,
      );
      act(() => {
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { step: "applying", stepAt: Date.now() });
      });
      expect(await screen.findByTestId("sandbox-setup-stop")).toBeDefined();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
    },
  );
});

describe("the ready line above an agent whose first message waited", () => {
  function delivered(): PendingSandboxSend {
    return pendingSend({
      id: SEND_ID,
      delivery: {
        chatId: "chat-1",
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      },
    });
  }

  it.each([false, true])(
    "keeps the ready line quiet on an equal list (delivery %s)",
    async (hasDelivery) => {
      if (hasDelivery) usePendingSandboxSendStore.getState().add(delivered());
      const row = sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        idleMinutes: 45,
      });
      const decoy = { ...row, id: "another", displayName: "same-host decoy" };
      sandboxListState.realRows = true;
      const probe = sandboxReplyProbe(mocks.listSandboxes, [decoy, row]);
      render(
        <QueryClientProvider client={new QueryClient()}>
          {probe.measure(<SandboxReadyLineForChat chatId="chat-1" />)}
        </QueryClientProvider>,
      );
      await probe.equalReply();
      if (!hasDelivery) {
        expect(screen.queryByTestId("sandbox-ready-line-toggle")).toBeNull();
        return;
      }
      const toggle = screen.getByTestId("sandbox-ready-line-toggle");
      expect(toggle.textContent).toContain(row.displayName);
      await probe.changeRows([
        decoy,
        { ...row, displayName: "renamed", idleMinutes: 30 },
      ]);
      expect(toggle.textContent).toContain("renamed");
      fireEvent.click(toggle);
      expect(
        screen.getByTestId("sandbox-ready-line-detail").textContent,
      ).toContain("30 minutes");
    },
  );

  it("reads the sandbox's name and seconds to ready, and opens to the idle rule with the sandbox's own period", () => {
    usePendingSandboxSendStore.getState().add(delivered());
    mocks.sandboxes = [
      sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        displayName: "e2e-sbx-p1",
        idleMinutes: 45,
      }),
    ];
    render(<SandboxReadyLineForChat chatId="chat-1" />);

    expect(screen.getByTestId("sandbox-ready-line-toggle").textContent).toBe(
      "Sandbox ready·e2e-sbx-p1·24 s",
    );

    fireEvent.click(screen.getByTestId("sandbox-ready-line-toggle"));

    expect(screen.getByTestId("sandbox-ready-line-detail").textContent).toBe(
      "After 45 minutes with no agent turn, command at work, forwarded port in use or browser tab on screen, this sandbox suspends. Closing this tab does not stop running work or immediately stop charges; storage is charged while it's suspended or stopped.",
    );
  });

  it("shows nothing above an agent that was not a waiting send's", () => {
    usePendingSandboxSendStore.getState().add(delivered());

    render(<SandboxReadyLineForChat chatId="chat-other" />);

    expect(screen.queryByTestId("sandbox-ready-line")).toBeNull();
  });

  it("shows the signed-in account's own ready line, never another account's delivered message in the same chat", () => {
    usePendingSandboxSendStore.getState().add({
      ...delivered(),
      id: "send-other-account",
      userId: "user-other",
      text: "another account's message",
    });
    mocks.sandboxes = [
      sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        displayName: "e2e-sbx-own",
      }),
    ];
    const { rerender } = render(<SandboxReadyLineForChat chatId="chat-1" />);

    expect(screen.queryByTestId("sandbox-ready-line")).toBeNull();

    usePendingSandboxSendStore.getState().add(delivered());
    rerender(<SandboxReadyLineForChat chatId="chat-1" />);

    expect(screen.getByTestId("sandbox-ready-line-toggle").textContent).toBe(
      "Sandbox ready·e2e-sbx-own·24 s",
    );
  });
});

describe("a second Retry request that reaches an owner which is not at a Retry point", () => {
  let restoreLocks: () => void;

  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });

  afterEach(() => {
    restoreLocks();
  });

  /** Request A was taken up and acknowledged; the requester's stale click then wrote B. */
  async function seedAcknowledgedThenStale(): Promise<{
    readonly first: string;
    readonly second: string;
  }> {
    seed(SEEDED);
    const first = await useStagedSandboxStore
      .getState()
      .requestRetry(SURFACE, "user-1", "send-again");
    if (first === null) throw new Error("request A was not recorded");
    useStagedSandboxStore.getState().report(SURFACE, { retryHandledId: first });
    const second = await useStagedSandboxStore
      .getState()
      .requestRetry(SURFACE, "user-1", "send-again");
    if (second === null) throw new Error("request B was not recorded");
    return { first, second };
  }

  /** The real owner takes up request A first; the requester's stale click then writes B. */
  async function ownerAcknowledgesThenStale(): Promise<string> {
    seed(SEEDED);
    holdAgentDownloading();
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "not-sent" },
    });
    mount();
    const first = await useStagedSandboxStore
      .getState()
      .requestRetry(SURFACE, "user-1", "send-again");
    if (first === null) throw new Error("request A was not recorded");
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.retryHandledId).toBe(first);
    });
    // The retry cleared the failure: the owner now waits on the agent.
    expect(readStagedSandbox(SURFACE)?.failure ?? null).toBeNull();
    const second = await useStagedSandboxStore
      .getState()
      .requestRetry(SURFACE, "user-1", "send-again");
    if (second === null) throw new Error("request B was not recorded");
    return second;
  }

  /** The agent is still downloading, so the send is current but not ready. */
  function holdAgentDownloading(): void {
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
  }

  /** A fresh awake row and a ready agent: the one ordinary delivery. */
  async function expectOneOrdinaryDelivery(): Promise<void> {
    answerHost(SANDBOX_HOST, CODEX_READY);
    await waitForCreateChats(1);
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toMatchObject({ delivery: { hostId: SANDBOX_HOST } });
    });
    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
  }

  function expectCopyUntouched(): void {
    expect(createChatCalls()).toEqual([]);
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
      delivery: null,
    });
  }

  it("acknowledges the refused request B once the owner is waiting, and never delivers the copy for it", async () => {
    const second = await ownerAcknowledgesThenStale();
    const before = mocks.modelRefetches.length;

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.retryHandledId).toBe(second);
    });
    expectCopyUntouched();
    expect(mocks.modelRefetches.length).toBe(before);

    // The refused request must not mask the ordinary progress of the send.
    await expectOneOrdinaryDelivery();
  });

  it("acknowledges a refused request B and keeps the held Stop, the failure and the copy", async () => {
    const { second } = await seedAcknowledgedThenStale();
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const stopStage = readStagedSandbox(SURFACE);
    if (stopStage === null) throw new Error("the stage is missing");
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [SEND_ID]: { ...state.sends[SEND_ID], stopRequested: true, stopStage },
      },
    }));

    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.retryHandledId).toBe(second);
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.stopRequested,
    ).toBe(true);
    expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
      kind: "failed",
      code: "wake",
    });
    expectCopyUntouched();

    // The ordinary recovery of the held Stop still completes on a fresh stopped row.
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "stopped",
        }),
      ],
      Date.now() + 60_000,
    );
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(createChatCalls()).toEqual([]);
  });

  it("keeps request B acknowledged and the copy undelivered across a reload", async () => {
    const { second } = await seedAcknowledgedThenStale();
    holdAgentDownloading();
    await reloadPendingSandboxStores();
    mount();

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.retryHandledId).toBe(second);
    });
    expectCopyUntouched();

    await expectOneOrdinaryDelivery();
  });
});

describe("a retry-family button chosen in a window that does not own the send", () => {
  const CASES = [
    {
      label: "Retry after a refusal",
      action: "retry-stage",
      testId: "sandbox-refusal-retry",
      failure: { kind: "unverified" },
      shape: { phase: "handoff", created: true, elapsedSeconds: 24 },
    },
    {
      label: "Retry after a failed wake",
      action: "retry-stage",
      testId: "sandbox-setup-retry",
      failure: { kind: "failed", code: "wake", step: "booting" },
      shape: { phase: "handoff", created: true, elapsedSeconds: 24 },
    },
    {
      label: "Retry creation",
      action: "retry-creation",
      testId: "sandbox-setup-retry-creation",
      failure: { kind: "failed", code: "create", step: "creating" },
      shape: { phase: "creating", created: false, elapsedSeconds: 24 },
    },
    {
      label: "Keep waiting",
      action: "keep-waiting",
      testId: "sandbox-setup-keep-waiting",
      failure: null,
      shape: { phase: "creating", created: false, elapsedSeconds: 3600 },
    },
  ] as const;

  it.each(CASES)(
    "$label writes a request and runs nothing here",
    async ({ action, testId, failure, shape }) => {
      seed({ ...SEEDED, ...shape });
      if (failure !== null)
        useStagedSandboxStore.getState().report(SURFACE, { failure });
      const restoreQueued = queueBehindForeignHolder();
      try {
        mount();
        const button = await screen.findByTestId(testId);
        expect(ownsPendingSandboxSend(SEND_ID)).toBe(false);

        fireEvent.click(button);

        await waitFor(() => {
          expect(readStagedSandbox(SURFACE)?.retryRequest).toMatchObject({
            userId: "user-1",
            action,
          });
        });
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.createSandbox).not.toHaveBeenCalled();
        expect(createChatCalls()).toEqual([]);
      } finally {
        restoreQueued();
      }
    },
  );

  it("shows refusal and keeps the picked destination when a stage retry cannot be saved", async () => {
    const toastError = vi.spyOn(toast, "error");
    onTestFinished(() => toastError.mockRestore());
    seed({
      ...SEEDED,
      send: { request: { kind: "chat", parentId: null, placement: PANE } },
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "unverified" },
    });
    const retryKeyPrefix = recordMapStoragePrefix(
      persistKey(STORE_KEYS.stagedSandboxSend),
    );
    const originalSetItem = localStorage.setItem.bind(localStorage);
    const failedWrite = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith(retryKeyPrefix))
          throw new Error("retry ledger unavailable");
        originalSetItem.call(this, key, value);
      });
    onTestFinished(() => failedWrite.mockRestore());
    const restoreQueued = queueBehindForeignHolder();
    try {
      mount();
      fireEvent.click(await screen.findByTestId("sandbox-refusal-retry"));

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Couldn't retry this message.");
      });
      expect(readStagedSandbox(SURFACE)?.retryRequest).toBeUndefined();
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toMatchObject({
        text: "fix the login bug",
        request: { placement: PANE },
        settings: PICKED_SETTINGS,
      });
    } finally {
      restoreQueued();
    }
  });
});

it("shows refusal and keeps the picked destination when dispatch Retry cannot be saved", async () => {
  const toastError = vi.spyOn(toast, "error");
  onTestFinished(() => toastError.mockRestore());
  const request = { kind: "chat" as const, parentId: null, placement: PANE };
  seed({ ...SEEDED, send: { request } });
  mocks.createChatError = new Error("The reply was lost.");
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();

  await waitForCreateChats(1);
  await waitFor(() => {
    expect(
      screen.getByTestId("pending-sandbox-dispatch").textContent,
    ).toContain("Couldn't confirm the bot was created.");
  });
  const retryKeyPrefix = recordMapStoragePrefix(
    persistKey(STORE_KEYS.pendingSandboxSend),
  );
  const originalSetItem = localStorage.setItem.bind(localStorage);
  const failedWrite = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith(retryKeyPrefix))
        throw new Error("retry ledger unavailable");
      originalSetItem.call(this, key, value);
    });
  onTestFinished(() => failedWrite.mockRestore());
  fireEvent.click(await screen.findByTestId("pending-sandbox-dispatch-retry"));

  await waitFor(() => {
    expect(toastError).toHaveBeenCalledWith("Couldn't retry this message.");
  });
  expect(createChatCalls()).toHaveLength(1);
  expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
    text: "fix the login bug",
    request: { placement: PANE },
    settings: PICKED_SETTINGS,
    dispatch: { status: "uncertain" },
  });
});

describe("an owner that takes up each kind of retry request", () => {
  let restoreLocks: () => void;

  beforeEach(async () => {
    // A run an earlier case started on the shared surface must end first.
    await waitFor(
      () => {
        expect(stagedRunActive(SURFACE)).toBe(false);
      },
      { timeout: 8000 },
    );
    restoreLocks = installImmediateExclusiveLocks();
    answerHost(SANDBOX_HOST, CODEX_READY);
  });

  afterEach(() => {
    restoreLocks();
  });

  /**
   * Records every acknowledgement the stage carries. A wake or a readiness
   * Retry can deliver within the same turn, and delivery clears the stage, so
   * a later read of `retryHandledId` can find nothing however fast it looks.
   */
  async function requestAndMount(
    action: "retry-stage" | "retry-creation" | "keep-waiting",
  ): Promise<{ readonly id: string; readonly handled: readonly string[] }> {
    const handled: string[] = [];
    onTestFinished(
      useStagedSandboxStore.subscribe((state) => {
        const handledId = state.bySurface[SURFACE]?.retryHandledId;
        if (handledId !== undefined && handled.at(-1) !== handledId)
          handled.push(handledId);
      }),
    );
    const id = await useStagedSandboxStore
      .getState()
      .requestRetry(SURFACE, "user-1", action);
    if (id === null) throw new Error("the request was not recorded");
    mount();
    await settleAsyncWork();
    return { id, handled };
  }

  it("runs a wake Retry as one wake of the same sandbox, acknowledges it and settles to one delivery", async () => {
    seed({ ...SEEDED, phase: "creating", created: true });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "wake", step: "booting" },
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
    const { id, handled } = await requestAndMount("retry-stage");

    expect(handled).toEqual([id]);
    // The wake's run ends in the ordinary delivery; nothing outlives the case.
    await waitForCreateChats(1);
    await waitFor(() => {
      expect(stagedRunActive(SURFACE)).toBe(false);
    });
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
  });

  it("takes a refusal Retry as the readiness plan, acknowledges it and creates no other sandbox", async () => {
    seed(SEEDED);
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "unverified" },
    });
    const { id, handled } = await requestAndMount("retry-stage");

    expect(handled).toEqual([id]);
    expect(mocks.createSandbox).not.toHaveBeenCalled();
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
  });

  it("runs Retry creation as one fresh create and acknowledges it", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: false,
    });
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "create", step: "creating" },
    });
    const before = readStagedSandbox(SURFACE)?.clientRequestId;
    const { id, handled } = await requestAndMount("retry-creation");

    expect(handled).toEqual([id]);
    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
    expect(mocks.createSandbox.mock.calls[0][0].clientRequestId).not.toBe(
      before,
    );
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("runs Keep waiting after the wait budget ran out as one take-up of the same create", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: false,
      elapsedSeconds: 3600,
    });
    mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "timed-out", step: "creating" },
    });
    const before = readStagedSandbox(SURFACE)?.clientRequestId;
    const { id, handled } = await requestAndMount("keep-waiting");

    expect(handled).toEqual([id]);
    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
    expect(mocks.createSandbox.mock.calls[0][0].clientRequestId).toBe(before);
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  /** The record's persisted boundary, read at the instant an effect leaves. */
  function recordedBoundary(): number {
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      SEND_ID,
    );
    const raw = localStorage.getItem(key);
    if (raw === null) throw new Error("expected the persisted send");
    const boundary = sendOf(raw).observationRequestedAt;
    return typeof boundary === "number" ? boundary : 0;
  }

  it("persists the observation boundary before the owner's direct Retry creation reaches the control plane", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: false,
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "create", step: "creating" },
    });
    const before = recordedBoundary();
    const atCreate: number[] = [];
    mocks.createSandbox.mockImplementation(() => {
      atCreate.push(recordedBoundary());
      return Promise.resolve(CREDITS_REFUSED);
    });
    mount();

    fireEvent.click(await screen.findByTestId("sandbox-setup-retry-creation"));

    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
    expect(atCreate[0]).toBeGreaterThan(before);
  });

  it("persists the observation boundary before the owner's direct Keep waiting reaches the control plane", async () => {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      phase: "creating",
      created: false,
      elapsedSeconds: 3600,
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "timed-out", step: "creating" },
    });
    const before = recordedBoundary();
    const atCreate: number[] = [];
    mocks.createSandbox.mockImplementation(() => {
      atCreate.push(recordedBoundary());
      return Promise.resolve(CREDITS_REFUSED);
    });
    mount();

    fireEvent.click(await screen.findByTestId("sandbox-setup-keep-waiting"));

    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
    });
    expect(atCreate[0]).toBeGreaterThan(before);
  });

  it("persists the observation boundary before the owner's direct wake Retry wakes the sandbox", async () => {
    seed({ ...SEEDED, phase: "creating", created: true });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const before = recordedBoundary();
    const atWake: number[] = [];
    mocks.wake.mockImplementation(() => {
      atWake.push(recordedBoundary());
      return Promise.resolve({ kind: "awake" });
    });
    mount();

    fireEvent.click(await screen.findByTestId("sandbox-setup-retry"));

    await waitFor(() => {
      expect(mocks.wake).toHaveBeenCalledTimes(1);
    });
    expect(atWake[0]).toBeGreaterThan(before);
  });
});

describe("the record of an accepted create and the row it was seen as", () => {
  let restoreLocks: () => void;
  const freshList = (sentAt: number) =>
    ({ kind: "list", sentAt, mountedAt: 0 }) as const;

  /** The accepted create still booting, held by this window's driver. */
  function ownedWithHandedSend(sendFields: Partial<PendingSandboxSend>): void {
    seed({ ...SEEDED, phase: "creating", created: true, send: sendFields });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.listSandboxes.mockResolvedValue(listAnswers([]));
    mocks.listReadSentAt = 0;
    answerSandboxRows([], 0);
    mount();
  }
  const record = (sandboxId: string) =>
    usePendingSandboxSendStore
      .getState()
      .recordCreatedSandbox(SEND_ID, sandboxId);
  const markSeen = (
    sandboxId: string,
    observation: PendingSandboxObservation,
  ) =>
    usePendingSandboxSendStore
      .getState()
      .markSandboxRowSeen(SEND_ID, sandboxId, observation);
  const stored = () =>
    usePendingSandboxSendStore.getState().sends[SEND_ID]?.createdSandbox;

  beforeEach(() => {
    restoreLocks = installImmediateExclusiveLocks();
  });
  afterEach(async () => {
    cleanup();
    // A run a case started on the shared surface must end before the next.
    await waitFor(
      () => {
        expect(stagedRunActive(SURFACE)).toBe(false);
      },
      { timeout: 8000 },
    );
    restoreLocks();
  });

  it("is written unseen by the owner and read back, and a fresh present read marks it seen", async () => {
    ownedWithHandedSend({});
    await waitFor(() => {
      expect(record(SANDBOX_ID)).toBe(true);
    });
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
    expect(markSeen(SANDBOX_ID, freshList(Date.now() + 60_000))).toBe(true);
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
  });

  it("survives a reload, seen or not", async () => {
    ownedWithHandedSend({});
    await waitFor(() => {
      expect(record(SANDBOX_ID)).toBe(true);
    });
    await reloadPendingSandboxStores();
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
    mount();
    await waitFor(() => {
      expect(markSeen(SANDBOX_ID, freshList(Date.now() + 60_000))).toBe(true);
    });
    await reloadPendingSandboxStores();
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
  });

  it("is not undone by a stale window's snapshot of the same sandbox, but a new sandbox id still starts unseen", async () => {
    ownedWithHandedSend({});
    await waitFor(() => {
      expect(record(SANDBOX_ID)).toBe(true);
    });
    const stale = usePendingSandboxSendStore.getState().sends;
    expect(markSeen(SANDBOX_ID, freshList(Date.now() + 60_000))).toBe(true);

    // A window holding the unseen record persists its own change afterwards.
    usePendingSandboxSendStore.setState({
      sends: {
        ...stale,
        [SEND_ID]: { ...stale[SEND_ID], observationRequestedAt: Date.now() },
      },
    });
    await reloadPendingSandboxStores();
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });

    mount();
    await waitFor(() => {
      expect(record("sbx_next")).toBe(true);
    });
    await reloadPendingSandboxStores();
    expect(stored()).toEqual({ sandboxId: "sbx_next", rowSeen: false });
  });

  it("is about one sandbox: another id is not marked seen, and a new create id starts unseen again", async () => {
    ownedWithHandedSend({});
    await waitFor(() => {
      expect(record(SANDBOX_ID)).toBe(true);
    });
    expect(markSeen("sbx_other", freshList(Date.now() + 60_000))).toBe(false);
    expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
    expect(markSeen(SANDBOX_ID, freshList(Date.now() + 60_000))).toBe(true);
    expect(record("sbx_next")).toBe(true);
    expect(stored()).toEqual({ sandboxId: "sbx_next", rowSeen: false });
  });

  it.each([
    ["a read sent before the request", freshList(0)],
    [
      "a read of unknown provenance",
      { kind: "list", sentAt: null, mountedAt: 0 },
    ],
    [
      "an absence",
      {
        kind: "list",
        sentAt: Date.now() + 60_000,
        mountedAt: 0,
        missingSandboxId: SANDBOX_ID,
      },
    ],
    ["a non-list observation", { kind: "intent" }],
  ] as const)(
    "does not mark the row seen on %s",
    async (_name, observation) => {
      ownedWithHandedSend({});
      await waitFor(() => {
        expect(record(SANDBOX_ID)).toBe(true);
      });
      expect(markSeen(SANDBOX_ID, observation)).toBe(false);
      expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
    },
  );

  it("is never written for another account's send, or for a send nobody owns", async () => {
    ownedWithHandedSend({ userId: "user-other" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(record(SANDBOX_ID)).toBe(false);
    expect(stored()).toBeUndefined();
    expect(
      usePendingSandboxSendStore
        .getState()
        .recordCreatedSandbox("no-such-send", SANDBOX_ID),
    ).toBe(false);
  });

  it("registers a resumed creating stage's learned id that has no record yet, and keeps waiting through misses instead of calling it gone", async () => {
    const fresh = Date.now() + 60_000;
    // Written before the record existed: created id on the stage, no metadata.
    seed({ ...SEEDED, phase: "creating", created: true });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.listSandboxes.mockResolvedValue(listAnswers([]));
    mocks.listReadSentAt = fresh;
    answerSandboxRows([], fresh);
    mount();
    mocks.listReadSentAt = fresh + 1;
    answerSandboxRows([], fresh + 1);
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(stored()).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
    });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("is absent on a legacy record, which keeps the old reading and is not marked seen by a stranger id", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mocks.listSandboxes.mockResolvedValue(listAnswers([]));
    mocks.listReadSentAt = 0;
    answerSandboxRows([], 0);
    mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(stored()).toBeUndefined();
    expect(markSeen(SANDBOX_ID, freshList(Date.now() + 60_000))).toBe(false);
    expect(stored()).toBeUndefined();
  });
});

describe("a task with no chat whose message came back to its own composer on a sandbox at rest", () => {
  const FRESH = Date.now() + 60_000;
  const EXACT_SUSPENDED =
    "build-box is suspended. Your message wasn't sent. It's in Add bot.";
  const EXACT_STOPPED =
    "build-box is stopped. Your message wasn't sent. It's in Add bot.";
  const LINE = "rested-task-message-line";

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  function rowIn(state: SandboxSummary["state"]): SandboxSummary {
    return sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state,
      environmentId: PERSONAL_ENVIRONMENT_ID,
      guestConfigured: true,
      phase: "ready",
    });
  }

  /** What a give-back to the task's own composer leaves: the message and its sandbox. */
  function messageBackOn(target: StagedSandboxTarget): void {
    const modal = useNewConversationModalStore.getState();
    modal.setContent("epic-1", MESSAGE_CONTENT);
    modal.setReturnedSandbox("epic-1", { target, clientRequestId: null });
  }

  function atRest(state: "suspended" | "stopped"): void {
    answerSandboxRows([rowIn(state)], FRESH);
  }

  it.each([
    ["suspended", EXACT_SUSPENDED],
    ["stopped", EXACT_STOPPED],
  ] as const)(
    "says the message is in Add bot on a %s sandbox, with the action and no toast",
    async (state, exact) => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      atRest(state);
      mount();

      const line = await screen.findByTestId(LINE);
      expect(line.textContent).toContain(exact);
      expect(
        within(line).getByRole("button", { name: "Add bot" }),
      ).toBeDefined();
      expect(toastSpies.show).not.toHaveBeenCalled();
    },
  );

  it("updates the rested line in an empty strip only when its sandbox changes", async () => {
    openTask(true, []);
    messageBackOn(RESUME_TARGET);
    sandboxListState.realRows = true;
    const probe = sandboxReplyProbe(mocks.listSandboxes, [rowIn("suspended")]);
    render(
      <RunnerHostContext.Provider value={RUNNER_HOST}>
        <QueryClientProvider client={new QueryClient()}>
          {probe.measure(
            <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />,
          )}
        </QueryClientProvider>
      </RunnerHostContext.Provider>,
    );
    const line = await screen.findByTestId(LINE);
    await probe.equalReply();
    expect(line.textContent).toContain(EXACT_SUSPENDED);
    await probe.changeRows([rowIn("stopped")]);
    expect(screen.getByTestId(LINE).textContent).toContain(EXACT_STOPPED);
    expect(within(line).getByRole("button", { name: "Add bot" })).toBeTruthy();
    expect(screen.queryByTestId("pending-sandbox-sends")).toBeNull();
  });

  it("says it again after the draft is rehydrated as a reload would", async ({
    onTestFinished,
  }) => {
    onTestFinished(installImmediateExclusiveLocks());
    openTask(true, []);
    messageBackOn(RESUME_TARGET);
    atRest("suspended");
    await reloadTaskDrafts();
    mount();

    const line = await screen.findByTestId(LINE);
    expect(line.textContent).toContain(EXACT_SUSPENDED);
  });

  it("opens this task's new-conversation modal on Add bot, unnamed, with the message in place", async () => {
    openTask(true, []);
    messageBackOn(RESUME_TARGET);
    atRest("suspended");
    mount();

    fireEvent.click(
      within(await screen.findByTestId(LINE)).getByRole("button", {
        name: "Add bot",
      }),
    );

    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({ content: MESSAGE_CONTENT });
  });

  describe("says nothing", () => {
    async function expectNoLine(): Promise<void> {
      mount();
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId(LINE)).toBeNull();
    }

    it("for a draft the person typed", async () => {
      openTask(true, []);
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", MESSAGE_CONTENT);
      atRest("suspended");
      await expectNoLine();
    });

    it("for a returned sandbox with an empty message", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      useNewConversationModalStore.getState().setContent("epic-1", {
        type: "doc",
        content: [{ type: "paragraph" }],
      });
      atRest("suspended");
      await expectNoLine();
    });

    it("once the sandbox has been woken", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      atRest("suspended");
      mount();
      await screen.findByTestId(LINE);

      answerSandboxRows([rowIn("awake")], FRESH + 1);

      await waitFor(() => {
        expect(screen.queryByTestId(LINE)).toBeNull();
      });
    });

    it("once the message has been sent", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      atRest("suspended");
      mount();
      await screen.findByTestId(LINE);

      act(() => {
        useNewConversationModalStore.getState().clearDraft("epic-1", null);
      });

      await waitFor(() => {
        expect(screen.queryByTestId(LINE)).toBeNull();
      });
    });

    it("for a task that has a chat", async () => {
      openTask(true, ["chat-1"]);
      messageBackOn(RESUME_TARGET);
      atRest("suspended");
      await expectNoLine();
    });

    it("until the task's snapshot has loaded", async () => {
      const handle = openTask(false, []);
      messageBackOn(RESUME_TARGET);
      atRest("suspended");
      await expectNoLine();

      act(() => {
        handle.store.setState({ snapshotLoaded: true });
      });

      expect((await screen.findByTestId(LINE)).textContent).toContain(
        EXACT_SUSPENDED,
      );
    });

    it("for another account's returned sandbox", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      useNewConversationModalStore.setState((state) => {
        const draft = state.draftPatchesByEpicId["epic-1"];
        if (draft?.returnedSandbox === undefined) return state;
        return {
          draftPatchesByEpicId: {
            ...state.draftPatchesByEpicId,
            "epic-1": {
              ...draft,
              returnedSandbox: { ...draft.returnedSandbox, userId: "user-2" },
            },
          },
        };
      });
      atRest("suspended");
      await expectNoLine();
    });

    it("for an awake sandbox the account has frozen", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      answerSandboxRows(
        [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: SANDBOX_HOST,
            state: "awake",
            frozen: true,
          }),
        ],
        FRESH,
      );
      await expectNoLine();
    });

    it("for a returned sandbox that is not yet created", async () => {
      openTask(true, []);
      messageBackOn(NEW_TARGET);
      atRest("suspended");
      await expectNoLine();
    });

    it("while the task has a pending send", async () => {
      openTask(true, []);
      messageBackOn(RESUME_TARGET);
      atRest("suspended");
      const creation = deferred<SandboxCreateFetchResult>();
      mocks.createSandbox.mockReturnValue(creation.promise);
      seed({
        ...SEEDED,
        send: { epicConfirmed: true },
        phase: "creating",
        created: false,
      });
      mount();

      await screen.findByTestId("pending-sandbox-sends");
      expect(screen.queryByTestId(LINE)).toBeNull();
      await act(async () => {
        creation.resolve(CREDITS_REFUSED);
        await creation.promise;
      });
    });
  });

  describe("beside a receipt for the same message", () => {
    /** A send found at rest on a restart: its message goes back to the composer. */
    async function recoverSendFoundAtRest(): Promise<void> {
      onTestFinished(installImmediateExclusiveLocks());
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        send: { request: { kind: "chat", parentId: null, placement: null } },
        phase: "creating",
        created: true,
      });
      mocks.listReadAt = FRESH;
      mocks.sandboxes = [rowIn("suspended")];
      mocks.listSandboxes.mockResolvedValue(listAnswers([rowIn("suspended")]));
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
    }

    it("shows only the task's line for a rested receipt that returned to the task", async () => {
      openTask(true, []);
      await recoverSendFoundAtRest();

      expect((await screen.findByTestId(LINE)).textContent).toContain(
        EXACT_SUSPENDED,
      );
      expect(screen.queryByTestId("sandbox-stopped-line")).toBeNull();
    });

    it("keeps the rested receipt's own line for a task that has a chat", async () => {
      openTask(true, ["chat-1"]);
      await recoverSendFoundAtRest();

      const line = await screen.findByTestId("sandbox-stopped-line");
      expect(line.textContent).toContain("build-box is suspended");
      expect(screen.queryByTestId(LINE)).toBeNull();
    });

    it.each(["stopped", "cancelled"] as const)(
      "keeps a %s receipt's own line and hides the task's",
      async (kind) => {
        openTask(true, []);
        messageBackOn(RESUME_TARGET);
        // Read before the receipt, so the list does not outlive it.
        answerSandboxRows([rowIn("suspended")], 1);
        const send = pendingSend({ id: SEND_ID, epicConfirmed: true });
        const returned = {
          kind: "task",
          epicId: "epic-1",
          parentId: null,
          placement: null,
          draftId: null,
        } as const;
        if (kind === "cancelled") {
          recordCancelledSandboxSend(send, returned);
        } else {
          useStagedSandboxStore.getState().stage(SURFACE, RESUME_TARGET);
          useStagedSandboxStore.getState().report(SURFACE, {
            createdSandboxId: SANDBOX_ID,
            createdHostId: SANDBOX_HOST,
          });
          const stage = readStagedSandbox(SURFACE);
          if (stage === null) throw new Error("expected the send's stage");
          recordStoppedSandboxSend(send, stage, "build-box", returned);
        }
        mount();

        const line = await screen.findByTestId("sandbox-stopped-line");
        expect(line.textContent).not.toContain("is suspended. Your message");
        expect(screen.queryByTestId(LINE)).toBeNull();
      },
    );
  });
});

describe("the queued-send strip once its sandbox is proved gone", () => {
  let restoreLocks: () => void;

  beforeEach(async () => {
    // A run an earlier case started on the shared surface must end first.
    await waitFor(
      () => {
        expect(stagedRunActive(SURFACE)).toBe(false);
      },
      { timeout: 8000 },
    );
    restoreLocks = installImmediateExclusiveLocks();
    answerHost(SANDBOX_HOST, CODEX_READY);
  });

  afterEach(() => {
    restoreLocks();
  });

  const KINDS = [
    {
      kind: "an existing sandbox",
      target: RESUME_TARGET,
      action: "retry-stage",
      testId: "sandbox-setup-retry",
      wakes: 1,
      creates: 0,
    },
    {
      kind: "a new sandbox",
      target: NEW_TARGET,
      action: "retry-creation",
      testId: "sandbox-setup-retry-creation",
      wakes: 0,
      creates: 1,
    },
  ] as const;
  const CASES = KINDS.flatMap((kind) => [
    { ...kind, gone: false },
    { ...kind, gone: true },
  ]);

  /** The wait, ended by a list read that proved its sandbox gone or not. */
  function seedFailed(target: StagedSandboxTarget, gone: boolean): void {
    seed({
      ...SEEDED,
      send: { epicConfirmed: true },
      target,
      phase: "creating",
      created: true,
    });
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "failed", code: "gone", step: "booting", gone },
    });
  }

  it.each(CASES)(
    "offers its retry for $kind only while it is not proved gone (gone: $gone), and keeps Cancel",
    async ({ target, testId, gone }) => {
      seedFailed(target, gone);
      mount();

      await screen.findByTestId("sandbox-setup-cancel");
      expect(screen.queryByTestId(testId) === null).toBe(gone);
    },
  );

  it.each(CASES)(
    "takes up another window's retry of $kind only while it is not proved gone (gone: $gone)",
    async ({ target, action, gone, wakes, creates }) => {
      seedFailed(target, gone);
      mocks.createSandbox.mockResolvedValue(CREDITS_REFUSED);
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
      const handled: string[] = [];
      onTestFinished(
        useStagedSandboxStore.subscribe((state) => {
          const handledId = state.bySurface[SURFACE]?.retryHandledId;
          if (handledId !== undefined && handled.at(-1) !== handledId)
            handled.push(handledId);
        }),
      );
      const id = await useStagedSandboxStore
        .getState()
        .requestRetry(SURFACE, "user-1", action);
      if (gone) expect(id).toBeNull();
      else if (id === null) throw new Error("the request was not recorded");
      mount();
      await settleAsyncWork();

      expect(handled).toEqual(gone ? [] : [id]);
      expect(mocks.wake).toHaveBeenCalledTimes(gone ? 0 : wakes);
      expect(mocks.createSandbox).toHaveBeenCalledTimes(gone ? 0 : creates);
      if (gone)
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
          kind: "failed",
          gone: true,
        });
      await waitFor(() => {
        expect(stagedRunActive(SURFACE)).toBe(false);
      });
    },
  );
});
