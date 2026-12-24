import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => {
  // `toast` is CALLABLE as well as a namespace: the transport-class notice
  // deliberately uses the plain `toast(...)` rather than `toast.error(...)`,
  // because a transient, self-healing condition must not be framed as a
  // failure. A namespace-only mock would make that path throw rather than
  // fail an assertion, which is the confusing kind of red.
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      error: vi.fn(),
      success: vi.fn(),
      dismiss: vi.fn(),
    }),
  };
});

import { toast } from "sonner";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { recordHostOfFailedCall } from "@traycer-clients/shared/host-transport/host-failure-peer";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { TileDoorCoverLayer } from "@/components/hosts/tile-door-cover";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  clearHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { noteHostTokenRenewal } from "@/lib/host/host-door-observer";
import {
  isDoorCoverDrawn,
  useMarkDrawnDoorCover,
} from "@/stores/host/drawn-door-cover-store";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  classifyRecoverableForkFailure,
  isRecoverableLatestForkRefusal,
} from "@/lib/chats/recoverable-fork-refusal";
import {
  batchRefusalAdvice,
  isSilentHostError,
  toastFromHostError,
  classifySendRefusal,
  toastFromHostErrorOnFork,
  toastFromBackgroundHostError,
  toastSendRefusal,
  toastFromHostErrorWithDetail,
  toastUnknownOutcomeAfterRefusedRetry,
  isUnknownOutcomeTransportFailure,
  HOST_UNSUPPORTED_MESSAGE,
} from "@/lib/host-error-toast";
import {
  ConfigurationNotReadError,
  SettingsSaveSignInEndedError,
} from "@/lib/environment/settings-save-follow";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  createHostRpcTierPlan,
  hostRpcRouteOf,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostOfFailedCall,
  recordingRefusedHost,
} from "@/lib/host/refused-host";
import { unsupportedHostMethodError } from "@traycer/protocol/host-transport/remote/unavailable-method-degrade";
import {
  markMayHaveReachedHost,
  markNeverSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  fatalDoorRefusal,
  POOL_DOOR_HOST_ID,
  signInForUnaryTest,
  UNARY_DOOR_HOST_ID,
  UNARY_DOOR_SIGN_IN,
  UNARY_DOOR_USER_ID,
  unaryDoorHarness,
} from "./fixtures/unary-door-harness";

function makeError(code: HostRpcError["code"], message: string): HostRpcError {
  return new HostRpcError({
    code,
    message,
    requestId: "req-toast",
    method: "epic.revokeCollaborator",
    fatalDetails: null,
  });
}

function unauthorizedFatal(
  requestId: string,
  method: string,
  reason: string,
  retryable: boolean,
): HostRpcError {
  return new HostRpcError({
    code: "UNAUTHORIZED",
    message: reason,
    requestId,
    method,
    fatalDetails: {
      code: "UNAUTHORIZED",
      reason,
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...(retryable ? { retryable: true } : {}),
    },
  });
}

function doorReasonUnauthorized(
  doorReason: NonNullable<HostRpcError["doorRefusal"]>["doorReason"],
): HostRpcError {
  return new HostRpcError({
    code: "UNAUTHORIZED",
    message: "host refusal",
    requestId: `req-${doorReason}`,
    method: "epic.revokeCollaborator",
    fatalDetails: null,
    doorRefusal: {
      code: "UNAUTHORIZED",
      reason: "host refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: false,
      doorReason,
    },
  });
}

function doorReasonError(
  code: HostRpcError["code"],
  doorReason: NonNullable<HostRpcError["doorRefusal"]>["doorReason"],
): HostRpcError {
  return new HostRpcError({
    code,
    message: "host refusal",
    requestId: `req-${code}-${doorReason}`,
    method: "epic.revokeCollaborator",
    fatalDetails: null,
    doorRefusal: {
      code: "UNAUTHORIZED",
      reason: "host refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: false,
      doorReason,
    },
  });
}

function DoorCoverPane(props: {
  readonly hostId: string;
  readonly paneVisible: boolean;
  readonly tabSelected: boolean;
}): ReactNode {
  return createElement(
    PaneVisibilityContext.Provider,
    { value: props.paneVisible },
    createElement(
      TabBodySelectedContext.Provider,
      { value: props.tabSelected },
      createElement(TileDoorCoverLayer, {
        hostId: props.hostId,
        cover: { kind: "team-membership-required" },
      }),
    ),
  );
}

describe("toastFromHostError", () => {
  afterEach(() => {
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("shows permission copy for FORBIDDEN", () => {
    toastFromHostError(makeError("FORBIDDEN", "test error"), "fallback");
    expect(toast.error).toHaveBeenCalledWith(
      "You don't have permission to do that.",
    );
  });

  it("uses transient verification copy for a retryable persistent door refusal", () => {
    const error = new HostRpcError({
      code: "UNAUTHORIZED",
      message: "the host did not admit this token",
      requestId: "req-persistent-door",
      method: "host.echo",
      fatalDetails: null,
      doorRefusal: {
        code: "UNAUTHORIZED",
        reason: "the host did not admit this token",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
        doorReason: "not_admitted",
      },
    });

    toastFromHostError(error, "fallback");
    expect(toast.error).toHaveBeenCalledWith(
      "The host couldn't verify your session. Try again in a moment.",
    );
  });

  it("shows the host's own sentence when it refuses an account as environment-managed", () => {
    toastFromHostError(
      makeError(
        "environment-managed",
        "Managed by your environment — sign in there.",
      ),
      "Couldn't confirm sign-in.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Managed by your environment — sign in there.",
    );
  });

  it("shows the app's own sentence for a save whose computer left its environment", () => {
    toastFromHostError(
      makeError(
        "host-left-environment",
        "These settings no longer apply to this computer. Nothing was saved.",
      ),
      "Couldn't remove profile.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "These settings no longer apply to this computer. Nothing was saved.",
    );
  });

  it("shows its own sentence for a computer that has not read its configuration yet, and the fallback for a plain error of the same words", () => {
    const message =
      "This computer hasn't read your configuration yet. Try again in a moment.";
    toastFromHostError(
      new ConfigurationNotReadError("environment.configuration.item.write"),
      "Couldn't remove profile.",
    );
    expect(toast.error).toHaveBeenLastCalledWith(message);

    toastFromHostError(
      makeError("RPC_ERROR", message),
      "Couldn't remove profile.",
    );
    expect(toast.error).toHaveBeenLastCalledWith("Couldn't remove profile.");
  });

  describe("a save whose sign-in ended", () => {
    const priorMetadata = useAuthStore.getState().contextMetadata;

    afterEach(() => {
      useAuthStore.setState({ contextMetadata: priorMetadata });
    });

    function endedOnAnOpenPage(): {
      readonly error: SettingsSaveSignInEndedError;
      readonly closePage: () => void;
    } {
      useAuthStore.setState({
        contextMetadata: { userId: "user-a", username: "user-a" },
      });
      const page = renderHook(() => useSaveNotice());
      return {
        error: new SettingsSaveSignInEndedError(
          "providers.setEnabled",
          page.result.current(),
          null,
          null,
        ),
        closePage: page.unmount,
      };
    }

    it("toasts exactly the page's fallback while its page is open, with no report-issue action even where one is offered", () => {
      const { error } = endedOnAnOpenPage();
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      try {
        toastFromHostError(error, "Couldn't remove profile.");
      } finally {
        useDesktopDialogStore.setState({ reportIssueAvailable: false });
      }
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Couldn't remove profile.");
    });

    it("toasts nothing once its page has closed", () => {
      const { error, closePage } = endedOnAnOpenPage();
      closePage();

      toastFromHostError(error, "Couldn't remove profile.");

      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  it("shows last-owner copy when the host message preserves that reason", () => {
    toastFromHostError(
      makeError("RPC_ERROR", "Cannot revoke the last owner"),
      "Couldn't remove collaborator.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Can't revoke the only Owner. Transfer ownership first.",
    );
  });

  it("says to open a task first when the host refuses a rename for it", () => {
    toastFromHostError(
      makeError(
        "RPC_ERROR",
        "Open this task in Traycer first, then try again.",
      ),
      "Couldn't rename task.",
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Open this task in Traycer first, then try again.",
    );
  });

  it("keeps generic permission copy for other FORBIDDEN errors", () => {
    toastFromHostError(
      makeError("FORBIDDEN", "User cannot revoke someone else"),
      "fallback",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "You don't have permission to do that.",
    );
  });

  // The host's epic role gates state the missing role in a fixed phrase
  // (`auth-helpers.ts`: "This request does not have editor|owner access to
  // ..."). Branching on it turns "You don't have permission to do that." - the
  // toast a viewer got for clicking Clone on a shared agent, indistinguishable
  // from a bug - into the reason. The host text carries no account id (that is
  // the host's own log rule), and the epic id it does carry stays out of the
  // toast.
  it("says the task cannot be changed when the host's editor gate refused", () => {
    toastFromHostError(
      makeError(
        "FORBIDDEN",
        "This request does not have editor access to epic 'epic-1'",
      ),
      "Couldn't create agent.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "You can't make changes to this task.",
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringContaining("epic-1"),
    );
  });

  it("names the owner requirement when the host's owner gate refused", () => {
    toastFromHostError(
      makeError(
        "FORBIDDEN",
        "This request does not have owner access to epic 'epic-1'",
      ),
      "fallback",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Only this task's owner can do that.",
    );
  });

  it("names the team plan when the cloud refused a team share for lack of one", () => {
    // The cloud's refusal is a plan matter, not a role matter, and its fixed
    // phrase is the only signal on the wire; a reader told "no permission"
    // would go looking for an access setting that does not exist.
    toastFromHostError(
      makeError(
        "FORBIDDEN",
        "Sharing with this team requires a paid team plan",
      ),
      "fallback",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "This team needs the Sync plan before it can share tasks.",
    );
  });

  it("shows sign-in copy for UNAUTHORIZED", () => {
    toastFromHostError(makeError("UNAUTHORIZED", "test error"), "fallback");
    expect(toast.error).toHaveBeenCalledWith("Please sign in again.");
  });

  it("uses verify-session copy for retryable UNAUTHORIZED host failures", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");
    const reason = "Signing key unavailable: request timed out";

    toastFromHostError(
      unauthorizedFatal("req-retryable-auth", "providers.list", reason, true),
      "Couldn't refresh providers.",
    );

    expect(toast.error).toHaveBeenCalledWith(
      "The host couldn't verify your session. Try again in a moment.",
      { id: "host-error:UNAUTHORIZED:UNAUTHORIZED", cancel: null },
    );
    expect(
      useAppLocalNotificationsStore.getState().byId[
        "host.error:UNAUTHORIZED:UNAUTHORIZED"
      ],
    ).toMatchObject({
      message: "The host couldn't verify your session. Try again in a moment.",
      detail: reason,
    });
  });

  it("collapses repeated same-cause fatal failures into one resurfacing feed entry", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      unauthorizedFatal(
        "req-1",
        "providers.list",
        "Expected 200 OK from the JSON Web Key Set endpoint",
        false,
      ),
      "Couldn't load providers.",
    );
    useAppLocalNotificationsStore
      .getState()
      .markAsRead("host.error:UNAUTHORIZED:UNAUTHORIZED", 10);
    toastFromHostError(
      unauthorizedFatal(
        "req-2",
        "epic.list",
        "Host is not provisioned - sign in on this machine to authorize it",
        false,
      ),
      "Couldn't load epics.",
    );

    const state = useAppLocalNotificationsStore.getState();
    expect(state.orderedIds).toEqual(["host.error:UNAUTHORIZED:UNAUTHORIZED"]);
    expect(state.byId["host.error:UNAUTHORIZED:UNAUTHORIZED"]).toMatchObject({
      message: "Please sign in again.",
      detail:
        "Host is not provisioned - sign in on this machine to authorize it",
      readAt: null,
    });
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenLastCalledWith("Please sign in again.", {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });
  });

  it("does not re-flip a recently acknowledged entry back to unread", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      unauthorizedFatal(
        "req-1",
        "providers.list",
        "Expected 200 OK from the JSON Web Key Set endpoint",
        false,
      ),
      "Couldn't load providers.",
    );
    const readAt = Date.now();
    useAppLocalNotificationsStore
      .getState()
      .markAsRead("host.error:UNAUTHORIZED:UNAUTHORIZED", readAt);
    toastFromHostError(
      unauthorizedFatal(
        "req-2",
        "epic.list",
        "Host is not provisioned - sign in on this machine to authorize it",
        false,
      ),
      "Couldn't load epics.",
    );

    const state = useAppLocalNotificationsStore.getState();
    expect(state.orderedIds).toEqual(["host.error:UNAUTHORIZED:UNAUTHORIZED"]);
    // A recurrence seconds after the user read the entry keeps it read but
    // still refreshes it with the latest cause detail.
    expect(state.byId["host.error:UNAUTHORIZED:UNAUTHORIZED"]).toMatchObject({
      readAt,
      detail:
        "Host is not provisioned - sign in on this machine to authorize it",
    });
    expect(state.unreadCount).toBe(0);
  });

  it("dedupes transport-failure toasts under one id without a feed entry", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "WebSocket closed before next frame",
        requestId: "req-transport",
        method: "epic.list",
        fatalDetails: null,
      }),
      "Couldn't load epics.",
    );

    // Policy changed deliberately: a transport cause no longer
    // renders through `reportableErrorToast` at all. The old assertion's
    // `cancel: null` was an artifact of `reportIssueAvailable` defaulting to
    // false under test - in the desktop app that flag is TRUE, so this path
    // really did attach a "Report issue" button to ordinary network weather,
    // across ~158 gesture call sites. The no-feed-entry half of this test
    // still holds and is kept.
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });

  it("shows rebind-blocked copy for WORKTREE_REBIND_BLOCKED", () => {
    toastFromHostError(
      makeError("WORKTREE_REBIND_BLOCKED", "Cannot rebind: chat is active."),
      "Couldn't create worktree.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Stop the active run before rebinding the worktree.",
    );
  });

  it("shows upgrade copy for E_HOST_UNSUPPORTED without an app-local failure row", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "host.notifications.markRead is not supported",
        requestId: "req-unsupported-mark-read",
        method: "host.notifications.markRead",
        fatalDetails: {
          code: "E_HOST_UNSUPPORTED",
          reason: "Method not advertised by this host",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
      "Couldn't dismiss the notification.",
    );

    expect(toast.error).toHaveBeenCalledWith(
      "This needs a newer Traycer host. Update the host to continue.",
      {
        id: "host-error:E_HOST_UNSUPPORTED:E_HOST_UNSUPPORTED",
        cancel: null,
      },
    );
    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });

  it.each([
    [POOL_HOST_ID, "Couldn't archive the agent.", 0],
    [
      "archive-computer",
      "This needs a newer Traycer host. Update the host to continue.",
      1,
    ],
  ] as const)(
    "uses the operation fallback for a pool routing refusal and upgrade copy for a computer refusal (%s)",
    async (hostId, expectedCopy, expectedDispatches) => {
      const queryClient = createAppQueryClient();
      let requestId = 0;
      const method = "agent.archive";
      const routingPlan = createHostRpcTierPlan(poolEntry);
      expect(hostRpcRouteOf(method)).toBe("target-host");
      const rawMessenger = new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `archive-${String((requestId += 1))}`,
        handlers: {
          "agent.archive": () => {
            throw unsupportedHostMethodError(method, "host-request");
          },
        },
      });
      const client = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        schedulingPolicy: hostRpcSchedulingPolicy,
        invalidator: createHostQueryInvalidator(queryClient),
        findHostById: (candidate): HostDirectoryEntry | null => {
          if (candidate === POOL_HOST_ID) return poolEntry;
          if (candidate === "archive-computer") {
            return remoteEntry(candidate, null);
          }
          return null;
        },
        routing: {
          plan: routingPlan,
          selectedHostId: () => null,
          serving: () => NO_SERVING_PEER_DECISION,
        },
        messenger: recordingRefusedHost(rawMessenger),
      });
      client.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "guide-token",
        }),
      );

      let refusal: HostRpcError | null = null;
      try {
        await client.createRequesterForHostId(hostId).request(method, {
          epicId: "epic-a",
          agentId: "agent-a",
          senderAgentId: "sender-a",
        });
      } catch (cause) {
        if (!(cause instanceof HostRpcError)) throw cause;
        refusal = cause;
      }

      expect(refusal?.code).toBe(
        hostId === POOL_HOST_ID ? "E_COMPUTER_NEEDED" : "E_HOST_UNSUPPORTED",
      );
      expect(client.getRpcTierPlan()).toBe(routingPlan);
      expect(rawMessenger.calls).toHaveLength(expectedDispatches);
      if (expectedDispatches === 1) {
        expect(rawMessenger.calls[0]?.method).toBe(method);
        expect(rawMessenger.calls[0]?.authority.endpoint.hostId).toBe(hostId);
      }

      if (refusal === null) throw new Error("expected the archive refusal");
      toastFromHostError(refusal, "Couldn't archive the agent.");
      if (hostId === POOL_HOST_ID) {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(expectedCopy);
      } else {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(expectedCopy, {
          id: "host-error:E_HOST_UNSUPPORTED:E_HOST_UNSUPPORTED",
          cancel: null,
        });
      }
      expect(hostOfFailedCall(refusal)).toBe(hostId);

      client.dispose();
      queryClient.clear();
    },
  );

  it("keeps a pool's unsupported method reason out of the detail toast", async () => {
    const queryClient = createAppQueryClient();
    let requestId = 0;
    const method = "epic.resolveCloudChatHead";
    const rawMessenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `cloud-head-${String((requestId += 1))}`,
      handlers: {
        "epic.resolveCloudChatHead": () => {
          throw unsupportedHostMethodError(method, "host-request");
        },
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (candidate): HostDirectoryEntry | null =>
        candidate === POOL_HOST_ID ? poolEntry : null,
      messenger: recordingRefusedHost(rawMessenger),
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "cloud-head-token",
      }),
    );

    let refusal: HostRpcError | null = null;
    try {
      await client.createRequesterForHostId(POOL_HOST_ID).request(method, {
        taskId: "task-1",
        chatId: "chat-1",
        ownerUserId: "user-1",
      });
    } catch (cause) {
      if (!(cause instanceof HostRpcError)) throw cause;
      refusal = cause;
    }

    expect(refusal).not.toBeNull();
    expect(rawMessenger.calls).toHaveLength(1);
    if (refusal === null) throw new Error("expected the pool method refusal");
    expect(hostOfFailedCall(refusal)).toBe(POOL_HOST_ID);
    toastFromHostErrorWithDetail(refusal, "Couldn't load the published chat.");
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't load the published chat.",
      {
        id: "host-error:E_HOST_UNSUPPORTED:E_HOST_UNSUPPORTED",
        cancel: null,
      },
    );

    client.dispose();
    queryClient.clear();
  });

  it("uses fallback and records an E_HOST_UNSUPPORTED refusal carrying host_claimed", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");
    const error = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "host claimed by another account",
      requestId: "req-claimed-unsupported",
      method: "host.notifications.markRead",
      fatalDetails: {
        code: "E_HOST_UNSUPPORTED",
        reason: "host claimed by another account",
        incompatibleMethods: null,
        upgradeGuidance: null,
        doorReason: "host_claimed",
      },
    });

    toastFromHostError(error, "Couldn't resolve the notification.");

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't resolve the notification.",
      {
        id: "host-error:E_HOST_UNSUPPORTED:E_HOST_UNSUPPORTED",
        cancel: null,
      },
    );
    const state = useAppLocalNotificationsStore.getState();
    expect(state.orderedIds).toHaveLength(1);
    expect(state.byId[state.orderedIds[0]]).toMatchObject({
      message: "Couldn't resolve the notification.",
      detail: "host claimed by another account",
    });
  });

  it("names the host's full disk for E_HOST_STORAGE_FULL instead of the bare fallback", () => {
    toastFromHostError(
      makeError(
        "E_HOST_STORAGE_FULL",
        "The host computer is out of disk space.",
      ),
      "Couldn't create task.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "The host computer is out of disk space. Free some space on it, then try again.",
    );
  });

  it("keeps the disk-space copy when the caller asked for raw host detail", () => {
    toastFromHostErrorWithDetail(
      makeError(
        "E_HOST_STORAGE_FULL",
        "sqlite statement failed: shape=COMMIT code=SQLITE_FULL",
      ),
      "Couldn't create agent.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "The host computer is out of disk space. Free some space on it, then try again.",
    );
  });

  it("shows the fallback for any other error code", () => {
    toastFromHostError(
      makeError("RPC_ERROR", "test error"),
      "Couldn't do the thing.",
    );
    expect(toast.error).toHaveBeenCalledWith("Couldn't do the thing.");
  });

  it("shows the fallback for other error codes", () => {
    toastFromHostError(
      makeError("INCOMPATIBLE", "test error"),
      "custom fallback",
    );
    expect(toast.error).toHaveBeenCalledWith("custom fallback");
  });

  it("can append raw host detail for scoped mutation failures", () => {
    toastFromHostErrorWithDetail(
      makeError("RPC_ERROR", "No connected OpenCode providers."),
      "Couldn't start terminal agent session.",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't start terminal agent session. No connected OpenCode providers.",
    );
  });

  // Host detail is unbounded by construction. The
  // producer that motivated forwarding it - `worktreeCreateFailed` - joins one
  // line per failed workspace, each an absolute path plus raw git stderr, so
  // appended verbatim it is an arbitrarily tall toast.
  describe("bounds free-form host detail", () => {
    it("keeps a realistic single-line worktree reason intact", () => {
      // The failure this whole change set exists for. Cutting it would drop
      // the clause that says WHY, which is the entire value of forwarding it.
      const reason =
        "git worktree add failed for traycer/tidy-badger at " +
        "/Users/tgill/.traycer/worktrees/traycerai__traycer-internal/" +
        "repo-tidy-badger: fatal: a branch named 'traycer/tidy-badger' " +
        "already exists";
      toastFromHostErrorWithDetail(
        makeError("RPC_ERROR", reason),
        "Couldn't create agent.",
      );
      expect(toast.error).toHaveBeenCalledWith(
        `Couldn't create agent. ${reason}`,
      );
    });

    it("shows the first failure and COUNTS the rest for a multi-entry failure", () => {
      toastFromHostErrorWithDetail(
        makeError(
          "RPC_ERROR",
          ["first failed: fatal: a", "second failed: fatal: b", ""].join("\n"),
        ),
        "Couldn't create agent.",
      );
      // The count, not a silent first-line take: dropping the other folders
      // without saying so is the quiet omission this change set removes. The
      // trailing blank line must not be counted as a third entry.
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't create agent. first failed: fatal: a (+1 more)",
      );
    });

    it("truncates a single line that is a diagnostic dump rather than a sentence", () => {
      toastFromHostErrorWithDetail(
        makeError("RPC_ERROR", "x".repeat(400)),
        "Couldn't create agent.",
      );
      // Pinned exactly rather than "is shorter than the input": the cut has to
      // be at the documented cap and it has to SAY it was cut.
      expect(toast.error).toHaveBeenCalledWith(
        `Couldn't create agent. ${"x".repeat(240)}…`,
      );
    });

    it("falls back to the plain copy when the detail is only whitespace", () => {
      toastFromHostErrorWithDetail(
        makeError("RPC_ERROR", "\n  \n"),
        "Couldn't create agent.",
      );
      expect(toast.error).toHaveBeenCalledWith("Couldn't create agent.");
    });
  });
});

describe("transport-class causes never reach a reportable toast", () => {
  beforeEach(() => {
    // BEFORE, not after: `toast` is one shared mock function across this file
    // and the suites above leave calls on it, so a count assertion that only
    // cleared afterwards would inherit them.
    vi.clearAllMocks();
    __resetAppLocalNotificationsStoreForTests();
  });

  afterEach(() => {
    vi.clearAllMocks();
    __resetAppLocalNotificationsStoreForTests();
  });

  function transportFailure(method: string): HostTransportFailureError {
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Host is unreachable",
      requestId: `req-${method}`,
      method,
      fatalDetails: null,
    });
  }

  it("renders a plain, non-reportable notice instead of an error toast", () => {
    toastFromHostError(transportFailure("terminal.create"), "Couldn't create.");

    // The harm this replaces: `reportableErrorToast` drives `toast.error` AND
    // attaches a Report Issue affordance, so every flap invited a support
    // ticket for ordinary network weather across ~158 gesture call sites.
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("does not deposit a host-error notification that outlives the blip", () => {
    toastFromHostError(transportFailure("chat.rename"), "Couldn't rename.");

    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });

  it("collapses many gestures during one flap into a single toast id", () => {
    // A session-wide condition, not a per-operation failure: five gestures
    // colliding with one outage must read as one line. The default dedupe key
    // is per-operation, which is right for genuine failures and wrong here.
    toastFromHostError(transportFailure("terminal.create"), "a");
    toastFromHostError(transportFailure("chat.rename"), "b");
    toastFromHostErrorWithDetail(transportFailure("agent.configure"), "c");

    const ids = vi
      .mocked(toast)
      .mock.calls.map((call) => call[1]?.id)
      .filter((id): id is string => id !== undefined);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  function retryableTransportFailure(
    method: string,
  ): HostTransportFailureError {
    return new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Dial failed before the request was sent",
      requestId: `req-${method}`,
      method,
      fatalDetails: null,
    });
  }

  it("only claims the request didn't go through when the host provably never dispatched it", () => {
    // `RetryableTransportError` is the pre-send subclass: the request frame
    // never reached the host, which is exactly what makes it safe to retry a
    // non-idempotent method. A plain `HostTransportFailureError` is the
    // AMBIGUOUS post-send drop - the host may well have executed the call and
    // only the answer was lost - so telling the user it "didn't go through"
    // invites them to repeat a side effect that already happened. Deleting a
    // chat twice is the cheap version of that mistake.
    toastFromHostError(retryableTransportFailure("terminal.create"), "a");
    toastFromHostError(transportFailure("epic.deleteChat"), "b");

    const messages = vi
      .mocked(toast)
      .mock.calls.map((call) => call[0])
      .filter((message): message is string => typeof message === "string");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("didn't go through");
    expect(messages[1]).not.toContain("didn't go through");
    // Stating the outcome is unknown, not merely declining to state it: a
    // notice that says nothing about the operation reads as "it failed" too.
    expect(messages[1]).toMatch(/may or may not have gone through/i);
  });

  it("does not say a keyed request that was already sent never reached the host", () => {
    // Retryable because a keyed request can be replayed, not because it never
    // left: the host may have run it before the answer was lost. This is also
    // what a retry episode ends with after a sent-and-dropped first attempt.
    const keyedPostSend = new RetryableTransportError({
      replaySafetyFromKey: true,
      code: "RPC_ERROR",
      message: "connection dropped after dispatch",
      requestId: "req-keyed",
      method: "epic.deleteChat",
      fatalDetails: null,
    });

    toastFromHostError(keyedPostSend, "Couldn't delete agent.");

    const call = vi.mocked(toast).mock.calls[0];
    expect(call[0]).not.toContain("never received");
    expect(call[0]).not.toContain("didn't go through");
    expect(call[0]).toMatch(/may or may not have gone through/i);
    // On the ambiguous notice's own id, so a later pre-send line cannot
    // replace it with the reassuring one.
    toastFromHostError(transportFailure("epic.deleteChat"), "b");
    expect(call[1]?.id).toBe(vi.mocked(toast).mock.calls[1][1]?.id);
  });

  it("keeps the ambiguous notice on its own id so a pre-send notice cannot overwrite it", () => {
    // One shared id is right for one shared statement. These are two different
    // statements, and the ambiguous one is the load-bearing one - collapsing it
    // under a later "that didn't go through" would restore the overclaim by
    // the back door.
    toastFromHostError(transportFailure("epic.deleteChat"), "a");
    toastFromHostError(retryableTransportFailure("terminal.create"), "b");

    const ids = vi
      .mocked(toast)
      .mock.calls.map((call) => call[1]?.id)
      .filter((id): id is string => id !== undefined);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  function hostAttestedNoDispatchTimeout(
    method: string,
  ): HostTransportFailureError {
    // Exactly what `ws-rpc-client.ts`'s `hostFatalError` mints for the host's
    // typed `RPC_REQUEST_TIMEOUT` fatal: the RETRYABLE subclass, and yet
    // carrying the host's fatal frame in `fatalDetails`. Both halves are
    // deliberate upstream - the host ANSWERED, so there is a frame, and what it
    // answered is "I never dispatched your request", which is precisely the
    // no-dispatch guarantee that makes retrying a non-idempotent method safe.
    return new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Host timed out awaiting the request frame",
      requestId: `req-${method}`,
      method,
      fatalDetails: {
        code: "RPC_REQUEST_TIMEOUT",
        reason: "Host timed out awaiting the request frame",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      },
    });
  }

  it("reads a retryable attestation as transport even though it carries fatal details", () => {
    // The discriminator cannot be `fatalDetails === null` alone. On this error
    // `fatalDetails` is an ATTESTATION ("safe to retry, never dispatched"), not
    // a VERDICT ("the host was reached and refused") - opposite meanings behind
    // one field. Classifying it as a verdict is what turned a recoverable
    // transport condition into a durable failure row with a Report Issue
    // button, which is the exact shape this whole branch exists to remove.
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      hostAttestedNoDispatchTimeout("terminal.create"),
      "Couldn't create terminal.",
    );

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });

  it("keeps the no-dispatch guarantee in the copy for a retryable attestation", () => {
    // Fixing the classifier alone would move the bug one layer down: the
    // verdict branch keys on `code === "RPC_ERROR"` plus a non-empty reason,
    // which this error ALSO matches, so it would have rendered the host's raw
    // timeout reason as a terminal verdict.
    toastFromHostError(
      hostAttestedNoDispatchTimeout("chat.delete"),
      "Couldn't delete chat.",
    );

    const message = vi.mocked(toast).mock.calls[0][0];
    expect(message).toContain("didn't go through");
    expect(message).not.toContain("Host timed out awaiting the request frame");
  });

  function requestOnlyUnaryTimeout(method: string): HostTransportFailureError {
    // What `RemoteSession.unaryTimeoutError` mints when ONE unary outlives its
    // response deadline. `rejectUnary` tombstones that single stream and closes
    // it; the session stays `ready` and no reconnect is scheduled.
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: `Remote unary '${method}' timed out awaiting a response`,
      requestId: `req-${method}`,
      method,
      fatalDetails: null,
    });
  }

  it("never promises a reconnection that is not happening", () => {
    // Neither of these errors proves session recovery is active, and one of
    // them proves the opposite: a request-only unary timeout leaves the session
    // ready with nothing redialling. Promising recovery there tells the user to
    // wait for something that will never arrive.
    //
    // The ambiguous arm cannot be split, and that is stated rather than worked
    // around: a post-send socket drop (session genuinely lost, redial running)
    // and a unary timeout (session healthy) are both a plain
    // `HostTransportFailureError` with null `fatalDetails`. With no fact to
    // separate them, the honest copy is the one that claims neither. Narrating
    // recovery is the session-level affordance's job, not this toast's.
    toastFromHostError(requestOnlyUnaryTimeout("chat.rename"), "a");
    toastFromHostError(hostAttestedNoDispatchTimeout("terminal.create"), "b");
    toastFromHostError(retryableTransportFailure("epic.create"), "c");

    const messages = vi
      .mocked(toast)
      .mock.calls.map((call) => call[0])
      .filter((message): message is string => typeof message === "string");
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect(message).not.toMatch(/reconnect/i);
    }
  });

  function terminalTransportFailure(method: string): HostTransportFailureError {
    // Exactly the shape `RemoteSession.notReadyRejection` mints for a request
    // parked against a session that has gone terminal: the CLASS is transport,
    // the `code` is the generic `RPC_ERROR`, and the real verdict rides in
    // `fatalDetails`.
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: `req-${method}`,
      method,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: "Host access was revoked",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
  }

  it("keeps FATAL handling for a transport-class failure carrying a terminal verdict", () => {
    // The mirror image of the mistake this whole branch exists to fix. A
    // session closed by protocol incompatibility or revoked
    // access settles its parked requests as `HostTransportFailureError` - so
    // classifying on the class alone renders a FATAL as transport, promising a
    // reconnect that is not scheduled and burying the one thing the user could
    // act on. `fatalDetails` is the discriminator: a verdict means the host was
    // reached and answered, which is never a connection statement.
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");

    toastFromHostError(
      terminalTransportFailure("epic.list"),
      "Couldn't load epics.",
    );

    expect(toast).not.toHaveBeenCalled();
    // The copy states the CONDITION, not the operation. The caller's fallback
    // ("Couldn't load epics.") names something that was never attempted, and
    // the wire `code` is the generic `RPC_ERROR`, so routing on it alone would
    // land there.
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe(
      "Host access was revoked",
    );
    // And it deposits the durable row, whose detail carries the remediation -
    // the condition outlives the toast because, unlike a blip, it will not
    // heal on its own.
    const state = useAppLocalNotificationsStore.getState();
    expect(state.orderedIds).toHaveLength(1);
    expect(state.byId[state.orderedIds[0]]).toMatchObject({
      detail: "Host access was revoked",
    });
  });

  const NEVER_RECEIVED =
    "That didn't go through — the Traycer host never received it.";
  const NO_REPLY =
    "No reply came back, so this may or may not have gone through.";

  function closedBeforeSend(): HostTransportFailureError {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-closed-before-send",
      method: "epic.deleteChat",
      fatalDetails: null,
    });
    markNeverSent(error);
    return error;
  }

  it("says a session closed before the request left never received it", () => {
    toastFromHostError(closedBeforeSend(), "Couldn't delete.");

    expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(NEVER_RECEIVED);
    expect(vi.mocked(toast).mock.calls[0]?.[1]).toEqual({
      id: "host-transport-notice",
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps the no-reply line for an unmarked post-send drop", () => {
    toastFromHostError(transportFailure("epic.deleteChat"), "Couldn't delete.");

    expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(NO_REPLY);
    expect(vi.mocked(toast).mock.calls[0]?.[1]).toEqual({
      id: "host-transport-notice-unknown",
      description: undefined,
    });
  });

  it("keeps the verdict when a never-sent transport failure carries one", () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-closed-verdict",
      method: "epic.list",
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: "The protocol no longer matches",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    markNeverSent(error);

    toastFromHostError(error, "Couldn't load epics.");

    expect(toast).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "The protocol no longer matches",
    );
  });

  it("isUnknownOutcomeTransportFailure reads a session closed before send as known", () => {
    expect(isUnknownOutcomeTransportFailure(closedBeforeSend())).toBe(false);
  });

  it("isUnknownOutcomeTransportFailure reads an unmarked post-send drop as unknown", () => {
    expect(
      isUnknownOutcomeTransportFailure(transportFailure("epic.list")),
    ).toBe(true);
  });

  it("isUnknownOutcomeTransportFailure reads a plain error marked sent as unknown", () => {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "the session ended with the request pending",
      requestId: "req-sent-plain",
      method: "epic.deleteChat",
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    expect(isUnknownOutcomeTransportFailure(error)).toBe(true);
  });

  it("isUnknownOutcomeTransportFailure reads an abort after dispatch as known", () => {
    expect(
      isUnknownOutcomeTransportFailure(
        new HostRequestAbortedError({
          message: "aborted after send",
          requestId: "req-abort-dispatched",
          method: "epic.list",
          mayHaveDispatched: true,
        }),
      ),
    ).toBe(false);
  });

  it("stays completely silent for an aborted request", () => {
    // `HostRequestAbortedError extends HostTransportFailureError`, but it is
    // not a network condition at all - a caller-owned authority was replaced
    // or disposed (tab closed, host rebound). Saying "reconnecting" for what
    // was effectively a user navigation would be a NEW false statement.
    toastFromHostError(
      new HostRequestAbortedError({
        message: "authority replaced",
        requestId: "req-abort",
        method: "epic.subscribe",
        mayHaveDispatched: false,
      }),
      "Couldn't subscribe.",
    );

    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("leaves a retryable UNAUTHORIZED on its own reportable copy", () => {
    // The reason the branch is `instanceof HostTransportFailureError` and NOT
    // `isTransientHostRpcFailure`: the broader predicate also matches a
    // host-side JWKS outage, where the host WAS reached and DID answer. That
    // is not a connection statement and must keep its distinct copy rather
    // than being swallowed into the generic reconnecting notice.
    toastFromHostError(
      unauthorizedFatal("req-jwks", "epic.subscribe", "jwks unreachable", true),
      "Couldn't subscribe.",
    );

    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe("recognized non-credential door reasons in batch advice", () => {
  afterEach(() => {
    useAuthStore.getState().setSignedOut();
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  function signIn(): void {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
  }

  it.each(["clock_skew", "enrolment_broken"] as const)(
    "uses the caller fallback and no advice for %s",
    (doorReason) => {
      signIn();
      const refusal = doorReasonUnauthorized(doorReason);
      const fallback = "Couldn't revoke collaborator.";

      expect(isSilentHostError(refusal)).toBe(false);
      expect(batchRefusalAdvice([refusal], fallback)).toEqual([]);
      toastFromHostError(refusal, fallback);
      expect(toast.error).toHaveBeenCalledWith(fallback);
      expect(toast.error).not.toHaveBeenCalledWith("Please sign in again.");
    },
  );

  it("gives no sign-in advice for token_expired while signed in", () => {
    signIn();
    const refusal = doorReasonUnauthorized("token_expired");

    expect(batchRefusalAdvice([refusal], "fallback")).toEqual([]);
    useAuthStore.getState().setSignedOut();
    expect(batchRefusalAdvice([refusal], "fallback")).toEqual([
      "Please sign in again.",
    ]);
  });

  it.each([
    ["FORBIDDEN", "clock_skew"],
    ["FORBIDDEN", "enrolment_broken"],
    ["FORBIDDEN", "host_claimed"],
    ["E_HOST_UNSUPPORTED", "clock_skew"],
    ["E_HOST_UNSUPPORTED", "enrolment_broken"],
  ] as const)("uses the fallback for %s carrying %s", (code, doorReason) => {
    signIn();
    const refusal = doorReasonError(code, doorReason);
    const fallback = "Couldn't update this task.";

    expect(batchRefusalAdvice([refusal], fallback)).toEqual([]);
    toastFromHostError(refusal, fallback);
    expect(toast.error).toHaveBeenCalledWith(fallback);
  });

  it("does not silence token_expired under FORBIDDEN without a cover", () => {
    signIn();
    const refusal = doorReasonError("FORBIDDEN", "token_expired");

    expect(isSilentHostError(refusal)).toBe(false);
    useAuthStore.getState().setSignedOut();
    expect(batchRefusalAdvice([refusal], "fallback")).toEqual([
      "Please sign in again.",
    ]);
  });

  it("keeps the code-specific advice for reasonless FORBIDDEN and unsupported errors", () => {
    expect(
      batchRefusalAdvice([makeError("FORBIDDEN", "denied")], "fallback"),
    ).toEqual(["You don't have permission to do that."]);
    expect(
      batchRefusalAdvice(
        [makeError("E_HOST_UNSUPPORTED", "method unavailable")],
        "fallback",
      ),
    ).toEqual([HOST_UNSUPPORTED_MESSAGE]);
  });
});

describe("toastFromHostErrorOnFork", () => {
  afterEach(() => {
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it.each(["E_SHARE_PENDING_BUSY", "E_SHARE_PENDING_RECENT_ATTEMPT"] as const)(
    "tells Fork again in a moment, never about an invite (%s)",
    (code) => {
      toastFromHostErrorOnFork(
        makeError(code, "refused"),
        "Couldn't continue on the team host.",
      );

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
        "This task is still being set up. Fork again in a moment.",
      );
    },
  );

  it("gives any other share refusal the caller's fallback", () => {
    toastFromHostErrorOnFork(
      makeError("E_SHARE_NOT_OWNED", "refused"),
      "Couldn't continue on the team host.",
    );

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Couldn't continue on the team host.",
    );
  });

  it("leaves a non-share error to the shared mapping", () => {
    toastFromHostErrorOnFork(makeError("FORBIDDEN", "test error"), "fallback");

    expect(toast.error).toHaveBeenCalledWith(
      "You don't have permission to do that.",
    );
  });

  it("keeps the invite copy on toastFromHostError for the same busy refusal", () => {
    toastFromHostError(
      makeError("E_SHARE_PENDING_BUSY", "refused"),
      "Couldn't share.",
    );

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "This task is busy right now, so it hasn't finished reaching the cloud. Let the current work settle, then invite again.",
    );
  });

  it("uses fallback for a share code carrying clock_skew", () => {
    toastFromHostErrorOnFork(
      doorReasonError("E_SHARE_PENDING_BUSY", "clock_skew"),
      "Couldn't continue on the team host.",
    );

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't continue on the team host.",
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      "This task is still being set up. Fork again in a moment.",
    );
  });
});

describe("classifySendRefusal", () => {
  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  function signIn(): void {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
  }

  it.each([
    ["E_SHARE_PENDING_BUSY", { kind: "setting-up" }],
    ["E_SHARE_PENDING_RECENT_ATTEMPT", { kind: "setting-up" }],
    ["E_SHARE_PENDING_OFFLINE", { kind: "failed" }],
    ["E_SHARE_PENDING_UNVERIFIED", { kind: "failed" }],
    ["E_SHARE_PENDING_FAILED", { kind: "failed" }],
    ["E_SHARE_NOT_OWNED", { kind: "failed" }],
    ["E_SHARE_NEEDS_CLOUD_SYNC", { kind: "failed" }],
    ["E_SHARE_REFUSED", { kind: "failed" }],
    ["RPC_ERROR", { kind: "failed" }],
  ] as const)("sorts the code %s", (code, expected) => {
    expect(classifySendRefusal(makeError(code, "refused"))).toEqual(expected);
  });

  it.each([
    "test error",
    "This request does not have editor access to epic 'epic-1'",
    "This request does not have owner access to epic 'epic-1'",
  ])("gives way to the surface's line for FORBIDDEN: %s", (message) => {
    expect(classifySendRefusal(makeError("FORBIDDEN", message))).toEqual({
      kind: "failed",
    });
  });

  it("gives the landing send path the existing plan remedy for a team attachment refusal", () => {
    expect(
      classifySendRefusal(
        makeError(
          "FORBIDDEN",
          "Sharing with this team requires a paid team plan",
        ),
      ),
    ).toEqual({
      kind: "actionable",
      message: "This team needs the Sync plan before it can share tasks.",
    });
  });

  it("gives way for a retryable sign-in check", () => {
    expect(
      classifySendRefusal(
        unauthorizedFatal("req-jwks", "epic.attachEnvironment", "jwks", true),
      ),
    ).toEqual({ kind: "failed" });
  });

  it("fails a terminal sign-in without a cover while signed in", () => {
    signIn();
    expect(
      classifySendRefusal(
        unauthorizedFatal(
          "req-auth",
          "epic.attachEnvironment",
          "expired",
          false,
        ),
      ),
    ).toEqual({ kind: "failed" });
  });

  it("asks to sign in again for a terminal sign-in while signed out", () => {
    useAuthStore.getState().setSignedOut();
    expect(
      classifySendRefusal(
        unauthorizedFatal(
          "req-auth",
          "epic.attachEnvironment",
          "expired",
          false,
        ),
      ),
    ).toEqual({ kind: "actionable", message: "Please sign in again." });
  });

  it("sorts a reasoned refusal before the FORBIDDEN arm", () => {
    expect(
      classifySendRefusal(doorReasonError("FORBIDDEN", "clock_skew")),
    ).toEqual({ kind: "failed" });
    expect(
      classifySendRefusal(doorReasonError("FORBIDDEN", "token_expired")),
    ).toEqual({
      kind: "actionable",
      message: "Please sign in again.",
    });
  });

  it("names a full host disk", () => {
    expect(
      classifySendRefusal(makeError("E_HOST_STORAGE_FULL", "full")),
    ).toEqual({
      kind: "actionable",
      message:
        "The host computer is out of disk space. Free some space on it, then try again.",
    });
  });

  it("carries a terminal verdict's own reason", () => {
    expect(
      classifySendRefusal(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "closed",
          requestId: "req-verdict",
          method: "epic.attachEnvironment",
          fatalDetails: {
            code: "UNAUTHORIZED",
            reason: "Host access was revoked",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        }),
      ),
    ).toEqual({ kind: "actionable", message: "Host access was revoked" });
  });

  it("gives way for a stale write", () => {
    expect(
      classifySendRefusal(
        HostRpcError.fromWireEnvelope(
          {
            code: "ENVIRONMENT_WRITE_STALE",
            message: "The setting changed since it was read.",
            staleWrite: {
              changedBy: { kind: "dashboard" },
              currentRevision: 43,
            },
          },
          "req-stale",
          "epic.attachEnvironment",
        ),
      ),
    ).toEqual({ kind: "failed" });
  });

  it.each([
    [
      "a retryable transport error",
      new RetryableTransportError({
        replaySafetyFromKey: false,
        code: "RPC_ERROR",
        message: "Dial failed before the request was sent",
        requestId: "req-retryable",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
    ],
    [
      "a transport failure",
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Host is unreachable",
        requestId: "req-transport",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
    ],
    [
      // The host's typed no-dispatch timeout: the retryable subclass, yet
      // carrying a fatal frame whose `reason` the verdict mapping would
      // otherwise show as a terminal verdict.
      "a retryable attestation carrying fatal details",
      new RetryableTransportError({
        replaySafetyFromKey: false,
        code: "RPC_ERROR",
        message: "Host timed out awaiting the request frame",
        requestId: "req-attestation",
        method: "epic.attachEnvironment",
        fatalDetails: {
          code: "RPC_REQUEST_TIMEOUT",
          reason: "Host timed out awaiting the request frame",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
      }),
    ],
  ] as const)("gives way for %s", (_label, error) => {
    expect(classifySendRefusal(error)).toEqual({ kind: "failed" });
  });

  it.each([
    [
      "an abort",
      new HostRequestAbortedError({
        message: "authority replaced",
        requestId: "req-abort",
        method: "epic.attachEnvironment",
        mayHaveDispatched: false,
      }),
    ],
    ["an error that is not a host error", new Error("boom")],
  ] as const)("is silent for %s", (_label, error) => {
    expect(classifySendRefusal(error)).toEqual({ kind: "silent" });
  });
});

describe("toastSendRefusal", () => {
  afterEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("shows a transport failure as a plain notice, never an error", () => {
    toastSendRefusal(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Host is unreachable",
        requestId: "req-transport",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
      "Couldn't send your message.",
    );

    expect(toast).toHaveBeenCalledWith("Couldn't send your message.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows any other refusal as a reportable error", () => {
    toastSendRefusal(
      makeError("RPC_ERROR", "refused"),
      "Couldn't send your message.",
    );

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Couldn't send your message.",
    );
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("below-minimum host errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetAppLocalNotificationsStoreForTests();
  });

  afterEach(() => {
    vi.clearAllMocks();
    __resetAppLocalNotificationsStoreForTests();
  });

  function error(): HostBelowMinimumError {
    return new HostBelowMinimumError({
      requestId: "floor-request",
      method: "terminal.create",
    });
  }

  it("is a local HostRpcError, not an abort or transport failure", () => {
    const belowMinimum = error();

    expect(belowMinimum).toBeInstanceOf(HostRpcError);
    expect(belowMinimum).not.toBeInstanceOf(HostRequestAbortedError);
    expect(belowMinimum).not.toBeInstanceOf(HostTransportFailureError);
    expect(belowMinimum.code).toBe("RPC_ERROR");
    expect(mayHaveReachedHost(belowMinimum)).toBe(false);
    expect(belowMinimum.message).toBe(HOST_UPDATE_SKEW_COPY.title);
  });

  it.each([
    ["ordinary", toastFromHostError],
    ["detail-preserving", toastFromHostErrorWithDetail],
  ])(
    "shows only the existing update title through the %s gesture mapper",
    (_label, show) => {
      show(error(), "This fallback must not appear.");

      expect(vi.mocked(toast).mock.calls).toHaveLength(1);
      expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe(
        HOST_UPDATE_SKEW_COPY.title,
      );
      expect(toast.error).not.toHaveBeenCalled();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
    },
  );

  it("is silent for background work but keeps ordinary background failures visible", () => {
    toastFromBackgroundHostError(error(), "Couldn't restore the terminal.");

    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);

    toastFromBackgroundHostError(
      makeError("RPC_ERROR", "The host rejected the request."),
      "Couldn't restore the terminal.",
    );

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't restore the terminal.",
    );
  });
});

describe("a computer's own method refused on Traycer cloud", () => {
  afterEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("raises no toast for background work", () => {
    toastFromBackgroundHostError(
      makeError("E_COMPUTER_NEEDED", "This needs one of your computers"),
      "Couldn't list terminals.",
    );

    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ["ordinary", toastFromHostError],
    ["detail-preserving", toastFromHostErrorWithDetail],
  ])(
    "shows the operation's fallback, never the refusal's wording, through the %s gesture mapper",
    (_label, show) => {
      show(
        makeError("E_COMPUTER_NEEDED", "This needs one of your computers"),
        "Couldn't list terminals.",
      );

      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't list terminals.",
      );
    },
  );
});

describe("reasoned door refusal dispatch", () => {
  afterEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("toasts a background reasoned capability refusal but silences a reasonless one", () => {
    toastFromBackgroundHostError(
      doorReasonError("E_HOST_UNSUPPORTED", "host_claimed"),
      "Couldn't refresh notifications.",
    );
    expect(toast.error).toHaveBeenCalledWith("Couldn't refresh notifications.");

    vi.mocked(toast.error).mockClear();
    toastFromBackgroundHostError(
      makeError("E_HOST_UNSUPPORTED", "method unavailable"),
      "Couldn't refresh notifications.",
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("uses credential guidance after an unknown-outcome retry", () => {
    toastUnknownOutcomeAfterRefusedRetry(
      doorReasonError("E_IDEMPOTENCY_OUTCOME_UNKNOWN", "token_expired"),
      "Couldn't save the task.",
    );

    expect(toast).toHaveBeenCalledWith(
      "No reply came back, so this may or may not have gone through.",
      expect.objectContaining({
        description: "The retry was refused: Please sign in again.",
      }),
    );
  });
});

describe("unary credential refusals through the renderer messenger chain", () => {
  afterEach(() => {
    cleanup();
    clearHostDoorState(UNARY_DOOR_HOST_ID);
    clearHostDoorState(POOL_DOOR_HOST_ID);
    useAuthStore.getState().setSignedOut();
    vi.mocked(toast.error).mockClear();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("records a repeated not_admitted refusal and suppresses the caller toast while its cover is drawn", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });

    const error = await harness.call();
    expect(harness.sentBearers).toEqual([
      "held-host-token",
      "fresh-host-token-1",
    ]);
    expect(harness.mintCalls).toEqual([UNARY_DOOR_HOST_ID]);
    expect(
      useHostDoorStateStore.getState().byHost.get(UNARY_DOOR_HOST_ID),
    ).toMatchObject({ kind: "not-admitted" });

    renderHook(() => useMarkDrawnDoorCover(UNARY_DOOR_HOST_ID));
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps caller copy visible for a hidden tile cover and counts visible panes per host", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
        fatalDoorRefusal("UNAUTHORIZED", "not_admitted"),
      ],
    });
    const error = await harness.call();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (
      firstPaneVisible: boolean,
      firstTabSelected: boolean,
      secondPaneVisible: boolean,
      secondTabSelected: boolean,
    ): ReactNode =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          HostRuntimeTestProvider,
          null,
          createElement(DoorCoverPane, {
            hostId: UNARY_DOOR_HOST_ID,
            paneVisible: firstPaneVisible,
            tabSelected: firstTabSelected,
          }),
          createElement(DoorCoverPane, {
            hostId: UNARY_DOOR_HOST_ID,
            paneVisible: secondPaneVisible,
            tabSelected: secondTabSelected,
          }),
        ),
      );
    const view = render(tree(true, false, true, false));

    expect(screen.getAllByTestId("tile-door-cover")).toHaveLength(2);
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(false);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Couldn't update this task.",
    );

    view.rerender(tree(true, true, true, false));
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(true);
    vi.mocked(toast.error).mockClear();
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).not.toHaveBeenCalled();

    view.rerender(tree(true, false, true, false));
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(false);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledTimes(1);

    view.rerender(tree(true, true, true, true));
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(true);
    view.rerender(tree(false, true, true, true));
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(true);
    view.rerender(tree(false, true, false, true));
    expect(isDoorCoverDrawn(UNARY_DOOR_HOST_ID)).toBe(false);
  });

  it("does not mint twice while the token_expired replacement is still usable, then mints after expiry", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
      ],
    });

    const error = await harness.call();
    expect(harness.sentBearers).toHaveLength(2);
    expect(harness.mintCalls).toEqual([UNARY_DOOR_HOST_ID]);
    expect(
      useHostDoorStateStore.getState().byHost.has(UNARY_DOOR_HOST_ID),
    ).toBe(false);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this task.", {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });

    const replacement = harness.tokens.current(
      UNARY_DOOR_USER_ID,
      UNARY_DOOR_HOST_ID,
    );
    if (replacement === null) throw new Error("expected the replacement token");
    harness.setNow(replacement.expiresAtMs + 1);
    await harness.call();

    expect(harness.sentBearers).toHaveLength(4);
    expect(harness.mintCalls).toEqual([UNARY_DOOR_HOST_ID, UNARY_DOOR_HOST_ID]);
    expect(
      useHostDoorStateStore.getState().byHost.has(UNARY_DOOR_HOST_ID),
    ).toBe(false);
  });

  it("routes session_revoked through sign-in recovery without minting a host token", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [fatalDoorRefusal("UNAUTHORIZED", "session_revoked")],
    });

    const error = await harness.call();

    expect(harness.sentBearers).toHaveLength(1);
    expect(harness.mintCalls).toEqual([]);
    expect(harness.signInRevalidationCalls).toEqual(["stream"]);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this task.", {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });
  });

  it("uses the caller's line while signed in and sign-in advice while signed out for a reasonless refusal", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [
        makeError("UNAUTHORIZED", "the request's credential was refused"),
      ],
    });

    const signedInError = await harness.call();
    toastFromHostError(signedInError, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this task.");

    useAuthStore.getState().setSignedOut();
    vi.mocked(toast.error).mockClear();
    toastFromHostError(signedInError, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Please sign in again.");
    expect(harness.sentBearers).toHaveLength(1);
    expect(harness.mintCalls).toEqual([]);
  });

  it("revalidates the pool's reasonless refusal once across its two sends", async () => {
    signInForUnaryTest();
    const harness = await unaryDoorHarness({
      hostId: POOL_DOOR_HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", undefined),
        fatalDoorRefusal("UNAUTHORIZED", undefined),
      ],
    });

    const error = await harness.call();

    expect(harness.sentBearers).toEqual([
      UNARY_DOOR_SIGN_IN,
      `${UNARY_DOOR_SIGN_IN}-1`,
    ]);
    expect(harness.signInRevalidationCalls).toEqual(["unary"]);
    expect(harness.mintCalls).toEqual([]);
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this task.", {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });
  });

  it("does not let access-check-delayed cover a refused host-only token call", async () => {
    signInForUnaryTest();
    noteHostTokenRenewal(UNARY_DOOR_HOST_ID, true);
    const harness = await unaryDoorHarness({
      hostId: UNARY_DOOR_HOST_ID,
      refusals: [
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
        fatalDoorRefusal("UNAUTHORIZED", "token_expired"),
      ],
    });

    const error = await harness.call();

    expect(harness.sentBearers).toHaveLength(2);
    expect(harness.mintCalls).toEqual([UNARY_DOOR_HOST_ID]);
    expect(
      useHostDoorStateStore.getState().byHost.get(UNARY_DOOR_HOST_ID),
    ).toMatchObject({ kind: "access-check-delayed" });
    toastFromHostError(error, "Couldn't update this task.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this task.", {
      id: "host-error:UNAUTHORIZED:UNAUTHORIZED",
      cancel: null,
    });
  });
});

describe("profile refusals by code", () => {
  const DISABLED_SENTENCE =
    "Profile disabled — enable it or choose another profile";
  const FALLBACK = "Couldn't start the agent.";

  beforeEach(() => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
  });

  afterEach(() => {
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  const toasters = [
    ["toastFromHostErrorWithDetail", toastFromHostErrorWithDetail],
    ["toastFromHostError", toastFromHostError],
  ] as const;

  describe.each(toasters)("%s", (_name, toaster) => {
    // An older host sends this sentence under RPC_ERROR; it keeps the
    // fallback-plus-detail toast and its report action.
    it("leaves the disabled sentence under RPC_ERROR as a reportable fallback", () => {
      toaster(makeError("RPC_ERROR", DISABLED_SENTENCE), FALLBACK);

      const [message, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
      expect(message).toBe(
        toaster === toastFromHostErrorWithDetail
          ? `${FALLBACK} ${DISABLED_SENTENCE}`
          : FALLBACK,
      );
      expect(options?.cancel).toMatchObject({ label: "Report issue" });
    });

    // A computer recorded on the refusal adds no button: Settings may not
    // show that computer's accounts.
    it.each([
      ["PROFILE_DISABLED", DISABLED_SENTENCE],
      ["PROFILE_NOT_FOUND", "That profile no longer exists. Choose a profile."],
    ] as const)(
      "shows %s from a known computer as its sentence alone",
      (code, sentence) => {
        const error = makeError(code, sentence);
        recordHostOfFailedCall(error, "host-b");

        toaster(error, FALLBACK);

        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith(sentence);
      },
    );
  });

  describe("history-pending and history-unavailable fork refusals", () => {
    it("shows E_CHAT_HISTORY_PENDING as a retryable non-error notice and never classifies it as recoverable-without-history", () => {
      const pendingError = makeError(
        "E_CHAT_HISTORY_PENDING",
        "Cannot fork chat 'c-1' (history-pending): its history fact is still settling.",
      );
      expect(classifyRecoverableForkFailure(pendingError)).toBeNull();
      expect(
        isRecoverableLatestForkRefusal(pendingError, {
          epicId: "epic-1",
          parentId: null,
          chatId: "chat-fork-1",
          hostId: "host-1",
          title: "Clone",
          forkSource: {
            sourceChatId: "c-1",
            boundary: "latest",
            sourceOwnerUserId: null,
          },
        }),
      ).toBe(false);

      toastFromHostErrorWithDetail(pendingError, FALLBACK);

      expect(toast).toHaveBeenCalledWith(
        "This conversation's earlier history is still loading — try again in a moment.",
      );
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("shows E_CHAT_KIND_UNSTATED as a retryable non-error notice and never classifies it as recoverable-without-history", () => {
      const kindUnstatedError = makeError(
        "E_CHAT_KIND_UNSTATED",
        "Cannot fork chat 'c-1' (kind-unstated): its chat kind has not been determined yet.",
      );
      expect(classifyRecoverableForkFailure(kindUnstatedError)).toBeNull();
      expect(
        isRecoverableLatestForkRefusal(kindUnstatedError, {
          epicId: "epic-1",
          parentId: null,
          chatId: "chat-fork-1",
          hostId: "host-1",
          title: "Clone",
          forkSource: {
            sourceChatId: "c-1",
            boundary: "latest",
            sourceOwnerUserId: null,
          },
        }),
      ).toBe(false);

      toastFromHostErrorWithDetail(kindUnstatedError, FALLBACK);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledWith(
        "This conversation is still being checked — try again in a moment.",
      );
      expect(toast.error).not.toHaveBeenCalled();

      vi.mocked(toast).mockClear();
      toastFromHostError(kindUnstatedError, FALLBACK);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledWith(
        "This conversation is still being checked — try again in a moment.",
      );
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("shows E_CHAT_HISTORY_UNAVAILABLE as a reportable terminal error and never classifies it as recoverable-without-history", () => {
      const unavailableError = makeError(
        "E_CHAT_HISTORY_UNAVAILABLE",
        "Cannot fork chat 'c-1' (history-unavailable): its history provenance could not be verified.",
      );
      expect(classifyRecoverableForkFailure(unavailableError)).toBeNull();
      expect(
        isRecoverableLatestForkRefusal(unavailableError, {
          epicId: "epic-1",
          parentId: null,
          chatId: "chat-fork-1",
          hostId: "host-1",
          title: "Clone",
          forkSource: {
            sourceChatId: "c-1",
            boundary: "latest",
            sourceOwnerUserId: null,
          },
        }),
      ).toBe(false);

      toastFromHostErrorWithDetail(unavailableError, FALLBACK);

      const [message, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
      expect(message).toBe(
        "This conversation's earlier history couldn't be verified, so it can't be forked or cloned.",
      );
      expect(options?.cancel).toMatchObject({ label: "Report issue" });
    });
  });
});
