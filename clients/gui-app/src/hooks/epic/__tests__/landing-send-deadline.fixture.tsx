import "fake-indexeddb/auto";
import { createElement, type ReactNode } from "react";
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HELD_LANDING_SEND_DEADLINE_MS,
  type LandingSendSettlement,
  type LandingSendStamp,
  type LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  CreateEpicRequestV14,
  EpicCreateOwner,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useEpicCreateForClient,
  type EpicCreateDeadline,
} from "@/hooks/epic/use-epic-create-mutation";
import {
  beginLandingSend,
  landingSendDeadlineSignal,
  type LandingSend,
} from "@/lib/epics/held-landing-sends";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  installDesktopLandingSends,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const USER_ID = "user-deadline";

/** How far ahead of the test's start a stamped Send's deadline is. */
const DEADLINE_IN_MS = 5_000;

export interface CapturedCreateDeadline {
  readonly signal: AbortSignal | undefined;
  readonly pastDeadline: () => boolean;
  readonly canDispatch: () => boolean;
}

export interface DeadlineWindow {
  /**
   * Stamp a landing Send of `epicId` in main, which arms this window's
   * deadline for it, {@link DEADLINE_IN_MS} from now.
   */
  readonly stamp: (epicId: string) => Promise<void>;
  /** Settle synchronously while main answers the origin's stamp IPC. */
  readonly stampAndSettleDuringStamp: (
    epicId: string,
    duringStamp: (stamp: LandingSendStamp) => void,
  ) => Promise<void>;
  /** Settle through a second real main-process window. */
  readonly settleFromSibling: (
    draftId: string,
    stamp: LandingSendStamp,
    outcome: LandingSendSettlement,
  ) => void;
  /** Clear the main ledger through its desktop state service. */
  readonly clear: () => Promise<void>;
  /** Publish main's real `fresh-only` view while retirement evidence is held. */
  readonly holdCompleteEvidence: () => void;
  /** Publish main's complete view again after the incomplete-view assertion. */
  readonly restoreCompleteEvidence: () => void;
  /** Drop complete change notices to this renderer until explicitly restored. */
  readonly suppressOriginCompleteNotices: () => void;
  readonly restoreOriginCompleteNotices: () => void;
  readonly currentView: () => LandingSendsView | null;
  readonly authoritativeView: () => LandingSendsView;
  /** Run the clock to the deadline of the Send stamped for `epicId`. */
  readonly passDeadline: (epicId: string) => Promise<void>;
  readonly deadlineAt: (epicId: string) => number | null;
  readonly captureDeadline: (epicId: string) => CapturedCreateDeadline | null;
  readonly close: () => Promise<void>;
}

/** A desktop window over a fresh main, on a fake clock. */
export async function openDeadlineWindow(): Promise<DeadlineWindow> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
  const main = await LandingSendsTestMain.start(null);
  const sends = new Map<string, LandingSend>();
  const sibling = main.openWindow("w2");
  const origin = main.openWindow("w1");
  const originalCall = origin.landingSends.call;
  let suppressOriginCompleteNotices = false;
  let duringStamp: ((stamp: LandingSendStamp) => void) | undefined;
  const preload = {
    ...origin,
    landingSends: {
      ...origin.landingSends,
      call: (request: Parameters<typeof originalCall>[0]) => {
        const answer = originalCall(request);
        if (request.kind === "stamp" && answer.kind === "stamped")
          duringStamp?.(request.stamp);
        return answer;
      },
      onChange: (handler) =>
        origin.landingSends.onChange((view) => {
          if (suppressOriginCompleteNotices && view?.coverage === "complete")
            return;
          handler(view);
        }),
    },
  };
  installDesktopLandingSends(preload.landingSends);
  setLandingDraftDesktopProjectionBridge(
    createDesktopPerWindowProjectionBridge({
      update: preload.updateWindowState,
    }),
  );
  applyLandingDraftDesktopProjection(preload.firstSnapshot());
  preload.onSnapshot(applyLandingDraftDesktopProjection);
  const stamp = async (
    epicId: string,
    atStamp: ((stamp: LandingSendStamp) => void) | undefined,
  ): Promise<void> => {
    const draftId = `draft-${epicId}`;
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    const projected = flushLandingDraftProjection();
    await main.disk.flush();
    await projected;
    duringStamp = atStamp;
    let started: ReturnType<typeof beginLandingSend>;
    try {
      started = beginLandingSend({
        draftId,
        epicId,
        hostId: mockLocalHostEntry.hostId,
        accountId: USER_ID,
        sentAt: Date.now() - HELD_LANDING_SEND_DEADLINE_MS + DEADLINE_IN_MS,
      });
    } finally {
      duringStamp = undefined;
    }
    if (started.kind !== "send")
      throw new Error("expected the landing Send to be stamped");
    sends.set(epicId, started.send);
  };
  const window: DeadlineWindow = {
    stamp: (epicId) => stamp(epicId, undefined),
    stampAndSettleDuringStamp: (epicId, callback) => stamp(epicId, callback),
    settleFromSibling: (draftId, stamp, outcome) => {
      const answer = sibling.landingSends.call({
        kind: "settle",
        draftId,
        epicId: stamp.epicId,
        sentAt: stamp.sentAt,
        outcome,
      });
      if (answer.kind !== "settled")
        throw new Error(
          `sibling settlement returned ${answer.kind}${
            answer.kind === "unavailable" ? `: ${answer.reason}` : ""
          }`,
        );
    },
    clear: async () => {
      await main.service.clear({ requestId: "deadline-test-clear" });
    },
    holdCompleteEvidence: () => {
      main.store.setAccountRetirementEvidence(() => false);
      main.store.accountRetirementEvidenceChanged();
    },
    restoreCompleteEvidence: () => {
      main.store.setAccountRetirementEvidence(() => true);
      main.store.accountRetirementEvidenceChanged();
    },
    suppressOriginCompleteNotices: () => {
      suppressOriginCompleteNotices = true;
    },
    restoreOriginCompleteNotices: () => {
      suppressOriginCompleteNotices = false;
    },
    currentView: () => useLandingSendStamps.getState().view,
    authoritativeView: () => main.view(),
    passDeadline: async (epicId) => {
      const signal = landingSendDeadlineSignal(epicId);
      await vi.advanceTimersByTimeAsync(DEADLINE_IN_MS);
      expect(signal?.aborted).toBe(true);
    },
    deadlineAt: (epicId) => {
      const send = sends.get(epicId);
      if (send === undefined || send.stamp === null) return null;
      return send.stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS;
    },
    captureDeadline: (epicId) => {
      const send = sends.get(epicId);
      if (send === undefined) return null;
      return {
        signal: landingSendDeadlineSignal(epicId),
        pastDeadline: () => send.pastDeadline(),
        canDispatch: () => send.canDispatch(),
      };
    },
    close: async () => {
      vi.useRealTimers();
      sends.clear();
      setLandingDraftDesktopProjectionBridge(null);
      useLandingDraftStore.setState(
        useLandingDraftStore.getInitialState(),
        true,
      );
      useAuthStore.setState(useAuthStore.getInitialState(), true);
      await main.remove();
    },
  };
  return window;
}

function createVariables(
  epicId: string,
  owner: EpicCreateOwner | null,
): CreateEpicRequestV14 {
  return {
    epic: {
      id: epicId,
      title: "Epic",
      initialUserPrompt: "hi",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      createdBy: USER_ID,
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    owner,
    chat: null,
  };
}

/**
 * The real create hook on a real `HostClient` and request coordinator, with
 * the app's scheduling table, over `messenger`.
 */
export function mountCreate(
  messenger: IHostMessenger<HostRpcRegistry>,
  beforeMutationStart: (() => Promise<void>) | undefined,
  decorateRequester:
    | ((client: HostClient<HostRpcRegistry>) => HostClient<HostRpcRegistry>)
    | undefined,
) {
  const mutationCache = new MutationCache({
    onMutate: async () => {
      if (beforeMutationStart !== undefined) await beforeMutationStart();
    },
  });
  const queryClient = new QueryClient({
    mutationCache,
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
      origin: "renderer",
    }),
  );
  const requester = spine.createRequester(mockLocalHostEntry);
  const client =
    decorateRequester === undefined ? requester : decorateRequester(requester);
  const hook = renderHook(() => useEpicCreateForClient(client), {
    wrapper: (props: { readonly children: ReactNode }): ReactNode =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  });
  return {
    client,
    /** Press create; the outcome is not these tests' subject. */
    create: (
      epicId: string,
      deadline: EpicCreateDeadline | null,
      owner: EpicCreateOwner | null,
    ): Promise<unknown> => {
      // The caller captures this before mutateAsync, so the hook receives the
      // exact press-time lifetime even if TanStack waits in onMutate.
      const request = createVariables(epicId, owner);
      return hook.result.current
        .mutateAsync({ request, deadline })
        .catch((error: unknown) => error);
    },
    close: (): void => {
      hook.unmount();
      queryClient.clear();
      spine.dispose();
    },
  };
}
