import { useMemo } from "react";
import { create } from "zustand";
import {
  authorizesCloudCapability,
  signedInUserId,
  useAuthStore,
  type AuthStatus,
  type SignedOutCause,
} from "@/stores/auth/auth-store";
import {
  gateSecretGrantRequestDetail,
  isTerminalSecretRequestDecision,
  sameSecretGrantRequest,
  type SecretGrantDetailAccess,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";
import {
  readSecretRequestSharedState,
  recordSecretRequestTerminal,
} from "@/lib/sandboxes/secret-request-state";
import type { SecretRequestPermittedAction } from "@/lib/sandboxes/secret-request-view-model";

/**
 * Viewer's decision/read authority in an environment, learned from the
 * pending-request projection or seat read.
 *
 *  - `decider`: owner, admin, or editor (may read reason and answer requests).
 *  - `read-only`: member without write authority (private team reasons and
 *    grant controls are withheld).
 *  - `not-member`: caller is not a member of the environment (404 / removed;
 *    all privileged text and actions are scrubbed).
 */
export type SecretEnvironmentAccessVerdict =
  | "decider"
  | "read-only"
  | "not-member";

/**
 * One pending sandbox secret grant request read from the environment's
 * authoritative pending-request projection (`GET .../secrets/requests`).
 * Surfaces team requests that never pass through a personal host notification
 * sink, and reconciles with host/cloud notification rows without duplicating
 * any request already present in the notification feed.
 */
export interface ProjectedSecretGrantRequest {
  readonly feedId: string;
  readonly environmentId: string;
  readonly ownerKind: "organization" | "user";
  readonly teamName: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly detail: SecretsNotificationDetail;
  readonly permittedActions: readonly SecretRequestPermittedAction[];
}

export interface SettledSecretGrantRequest {
  readonly requestId: string;
  readonly environmentId: string | null;
  readonly status: string;
  readonly decidedBy: string | null;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly settledAt: number;
  /**
   * Retained when a projected request with no notification row settles during
   * this session, so Recent history renders its single terminal outcome once.
   */
  readonly projected: ProjectedSecretGrantRequest | null;
}

export interface SecretGrantRequestsState {
  readonly userId: string | null;
  readonly requests: readonly ProjectedSecretGrantRequest[];
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
  readonly settledByUserId: Readonly<
    Record<string, readonly SettledSecretGrantRequest[]>
  >;
  readonly openActionSurfaces: number;
}

const NO_PROJECTED_REQUESTS: readonly ProjectedSecretGrantRequest[] = [];
const NO_SETTLED_REQUESTS: readonly SettledSecretGrantRequest[] = [];
const EMPTY_ACCESS_MAP: Readonly<
  Record<string, SecretEnvironmentAccessVerdict>
> = {};

const INITIAL_STATE: SecretGrantRequestsState = {
  userId: null,
  requests: NO_PROJECTED_REQUESTS,
  environmentAccessById: EMPTY_ACCESS_MAP,
  settledByUserId: {},
  openActionSurfaces: 0,
};

export const useSecretGrantRequestsStore = create<SecretGrantRequestsState>(
  () => INITIAL_STATE,
);

export function resetSecretGrantRequestsStore(): void {
  useSecretGrantRequestsStore.setState(INITIAL_STATE);
}

/** Feed id used by keyboard navigation for projected pending/settled items. */
export function projectedSecretRequestFeedId(
  environmentId: string,
  requestId: string,
): string {
  return `secret-request:${environmentId}:${requestId}`;
}

export function noteSecretRequestActionSurfaceMounted(): () => void {
  useSecretGrantRequestsStore.setState((state) => ({
    openActionSurfaces: state.openActionSurfaces + 1,
  }));
  return () => {
    useSecretGrantRequestsStore.setState((state) => ({
      openActionSurfaces: Math.max(0, state.openActionSurfaces - 1),
    }));
  };
}

function environmentIdsLostMembership(
  accessById: Readonly<Record<string, SecretEnvironmentAccessVerdict>>,
): ReadonlySet<string> {
  const lost = new Set<string>();
  for (const [environmentId, verdict] of Object.entries(accessById)) {
    if (verdict === "not-member") lost.add(environmentId);
  }
  return lost;
}

export function publishProjectedSecretGrantRequests(input: {
  readonly userId: string | null;
  readonly requests: readonly ProjectedSecretGrantRequest[];
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
}): void {
  useSecretGrantRequestsStore.setState((state) => {
    const removed = environmentIdsLostMembership(input.environmentAccessById);
    const requests =
      removed.size === 0
        ? input.requests
        : input.requests.filter((item) => !removed.has(item.environmentId));
    let settledByUserId = state.settledByUserId;
    if (
      input.userId !== null &&
      removed.size > 0 &&
      Object.hasOwn(state.settledByUserId, input.userId)
    ) {
      const existing = state.settledByUserId[input.userId];
      const next = existing
        .map((entry) => {
          const environmentId =
            entry.environmentId ?? entry.projected?.environmentId ?? null;
          if (environmentId === null || !removed.has(environmentId)) {
            return entry;
          }
          if (entry.projected === null) {
            return entry;
          }
          return null;
        })
        .filter((entry): entry is SettledSecretGrantRequest => entry !== null);
      settledByUserId =
        next === existing
          ? settledByUserId
          : { ...state.settledByUserId, [input.userId]: next };
    }
    if (
      state.userId === input.userId &&
      state.requests === requests &&
      state.environmentAccessById === input.environmentAccessById &&
      settledByUserId === state.settledByUserId
    ) {
      return state;
    }
    return {
      userId: input.userId,
      requests,
      environmentAccessById: input.environmentAccessById,
      settledByUserId,
    };
  });
}

function matchedProjectedSecretGrantRequest(
  state: SecretGrantRequestsState,
  userId: string,
  environmentId: string | null,
  requestId: string,
): ProjectedSecretGrantRequest | null {
  if (state.userId !== userId) return null;
  return (
    state.requests.find((candidate) =>
      sameSecretGrantRequest(
        candidate.environmentId,
        candidate.detail.requestId,
        environmentId,
        requestId,
      ),
    ) ?? null
  );
}

function settledListAfterSecretGrantTerminal(input: {
  readonly existingList: readonly SettledSecretGrantRequest[];
  readonly environmentId: string | null;
  readonly requestId: string;
  readonly status: string;
  readonly decidedBy: string | null;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly settledAt: number;
  readonly matchedProjected: ProjectedSecretGrantRequest | null;
}): readonly SettledSecretGrantRequest[] | null {
  const existingIndex = input.existingList.findIndex((entry) =>
    sameSecretGrantRequest(
      entry.environmentId,
      entry.requestId,
      input.environmentId,
      input.requestId,
    ),
  );
  if (existingIndex >= 0) {
    const prev = input.existingList[existingIndex];
    const merged: SettledSecretGrantRequest = {
      requestId: prev.requestId,
      environmentId: input.environmentId ?? prev.environmentId,
      status: input.status,
      decidedBy: input.decidedBy ?? prev.decidedBy,
      resolutionKind: input.resolutionKind ?? prev.resolutionKind,
      secretName: input.secretName ?? prev.secretName,
      settledAt: prev.settledAt,
      projected: prev.projected ?? input.matchedProjected,
    };
    if (
      merged.environmentId === prev.environmentId &&
      merged.status === prev.status &&
      merged.decidedBy === prev.decidedBy &&
      merged.resolutionKind === prev.resolutionKind &&
      merged.secretName === prev.secretName &&
      merged.projected === prev.projected
    ) {
      return null;
    }
    const nextList = [...input.existingList];
    nextList[existingIndex] = merged;
    return nextList;
  }
  return [
    {
      requestId: input.requestId,
      environmentId:
        input.environmentId ?? input.matchedProjected?.environmentId ?? null,
      status: input.status,
      decidedBy: input.decidedBy,
      resolutionKind: input.resolutionKind,
      secretName: input.secretName,
      settledAt: input.settledAt,
      projected: input.matchedProjected,
    },
    ...input.existingList,
  ];
}

/**
 * Records a terminal outcome for `(environmentId, requestId)` so competing
 * views, pending projections, Needs You badges, and late stale pending frames
 * converge on one monotonic terminal state immediately.
 */
export function recordSecretGrantRequestSettled(input: {
  readonly userId: string | null;
  readonly requestId: string;
  readonly environmentId: string | null;
  readonly status: string;
  readonly decidedBy: string | null;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly linkedAccessMode?: string | null | undefined;
  readonly linkedPatterns?: readonly string[] | null | undefined;
  readonly settledAt: number;
}): void {
  if (input.userId === null || input.requestId.length === 0) return;
  if (!isTerminalSecretRequestDecision(input.status)) return;

  recordSecretRequestTerminal({
    userId: input.userId,
    environmentId: input.environmentId,
    requestId: input.requestId,
    status: input.status,
    resolutionKind: input.resolutionKind,
    secretName: input.secretName,
    linkedAccessMode: input.linkedAccessMode ?? null,
    linkedPatterns: input.linkedPatterns ?? null,
    decidedBy: input.decidedBy,
    settledAt: input.settledAt,
  });

  useSecretGrantRequestsStore.setState((state) => {
    const userId = input.userId;
    if (userId === null) return state;
    const existingList = state.settledByUserId[userId] ?? NO_SETTLED_REQUESTS;
    const matchedProjected = matchedProjectedSecretGrantRequest(
      state,
      userId,
      input.environmentId,
      input.requestId,
    );
    const nextList = settledListAfterSecretGrantTerminal({
      existingList,
      environmentId: input.environmentId,
      requestId: input.requestId,
      status: input.status,
      decidedBy: input.decidedBy,
      resolutionKind: input.resolutionKind,
      secretName: input.secretName,
      settledAt: input.settledAt,
      matchedProjected,
    });
    if (nextList === null) return state;
    return {
      settledByUserId: {
        ...state.settledByUserId,
        [userId]: nextList,
      },
    };
  });
}

export function findSettledSecretGrantRequest(input: {
  readonly userId: string | null;
  readonly settledList: readonly SettledSecretGrantRequest[];
  readonly environmentId: string | null;
  readonly requestId: string;
}): {
  readonly environmentId: string | null;
  readonly status: string;
  readonly decidedBy: string | null;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly settledAt: number;
} | null {
  const fromLedger = input.settledList.find((entry) =>
    sameSecretGrantRequest(
      entry.environmentId,
      entry.requestId,
      input.environmentId,
      input.requestId,
    ),
  );
  if (fromLedger !== undefined) {
    return {
      environmentId: fromLedger.environmentId ?? input.environmentId,
      status: fromLedger.status,
      decidedBy: fromLedger.decidedBy,
      resolutionKind: fromLedger.resolutionKind,
      secretName: fromLedger.secretName,
      settledAt: fromLedger.settledAt,
    };
  }
  const shared = readSecretRequestSharedState(
    input.userId,
    input.environmentId,
    input.requestId,
  );
  if (shared.terminal === null) return null;
  return {
    environmentId: shared.environmentId ?? input.environmentId,
    status: shared.terminal.status,
    decidedBy: shared.terminal.decidedBy,
    resolutionKind: shared.terminal.resolutionKind,
    secretName: shared.terminal.secretName,
    settledAt: shared.terminal.settledAt,
  };
}

/**
 * Computes whether the current viewer may read privileged reason and origin
 * context for a `secret.grant.requested` detail.
 *
 *Note: In unit tests where `authStatus` has never been initialized (`signed-out`
 * with no projected environments), a row passed directly into a standalone
 * component test only gates when an environment verdict is recorded OR when a
 * previously signed-in identity has transitioned/lost membership; in live feed
 * reconciliation (`enforceSignIn: true`), `signed-in` is strictly required.
 */
export function resolveSecretDetailAccess(input: {
  readonly detail: SecretsNotificationDetail;
  readonly authStatus: AuthStatus;
  readonly signedOutCause: SignedOutCause | null;
  readonly userId: string | null;
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
  readonly enforceSignIn: boolean;
}): SecretGrantDetailAccess {
  const explicitlySignedOutOrUnverified =
    input.authStatus === "unverified" ||
    input.authStatus === "signing-in" ||
    (input.authStatus === "signed-out" &&
      (input.signedOutCause ?? "unclassified") !== "unclassified");
  const signedIn = input.enforceSignIn
    ? authorizesCloudCapability(input.authStatus) && input.userId !== null
    : !explicitlySignedOutOrUnverified;
  if (!signedIn) {
    return { signedIn: false, canReadReason: false, canReadOrigin: false };
  }
  if (input.detail.canDecide === false) {
    return { signedIn: true, canReadReason: false, canReadOrigin: true };
  }
  const envId = input.detail.environmentId;
  if (envId !== null) {
    if (Object.hasOwn(input.environmentAccessById, envId)) {
      const verdict = input.environmentAccessById[envId];
      if (verdict === "not-member") {
        return { signedIn: true, canReadReason: false, canReadOrigin: false };
      }
      if (verdict === "read-only") {
        return { signedIn: true, canReadReason: false, canReadOrigin: true };
      }
    } else if (input.detail.teamName !== null) {
      return { signedIn: true, canReadReason: false, canReadOrigin: false };
    }
  }
  return { signedIn: true, canReadReason: true, canReadOrigin: true };
}

export function useProjectedSecretGrantRequests(): readonly ProjectedSecretGrantRequest[] {
  const authStatus = useAuthStore((state) => state.status);
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  const userId = useAuthStore(signedInUserId);
  const signedIn = authorizesCloudCapability(authStatus) && userId !== null;
  const storeUserId = useSecretGrantRequestsStore((state) => state.userId);
  const requests = useSecretGrantRequestsStore((state) => state.requests);
  const accessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const settledList = useSecretGrantRequestsStore((state) =>
    userId !== null
      ? (state.settledByUserId[userId] ?? NO_SETTLED_REQUESTS)
      : NO_SETTLED_REQUESTS,
  );
  // One array per store change: the merged rows and every inbox list built on
  // them key on its identity, so a new array each render rebuilds them all.
  return useMemo(() => {
    if (!signedIn || storeUserId !== userId) {
      return NO_PROJECTED_REQUESTS;
    }
    return requests.flatMap((item) => {
      const settled = findSettledSecretGrantRequest({
        userId,
        settledList,
        environmentId: item.environmentId,
        requestId: item.detail.requestId,
      });
      if (settled !== null) return [];
      const access = resolveSecretDetailAccess({
        detail: item.detail,
        authStatus,
        signedOutCause,
        userId,
        environmentAccessById: accessById,
        enforceSignIn: true,
      });
      if (!access.signedIn || !access.canReadReason || !access.canReadOrigin) {
        return [];
      }
      const gated = gateSecretGrantRequestDetail(item.detail, access);
      return gated === item.detail ? [item] : [{ ...item, detail: gated }];
    });
  }, [
    accessById,
    authStatus,
    requests,
    settledList,
    signedIn,
    signedOutCause,
    storeUserId,
    userId,
  ]);
}

export function useSettledProjectedSecretGrantRequests(): readonly SettledSecretGrantRequest[] {
  const authStatus = useAuthStore((state) => state.status);
  const userId = useAuthStore(signedInUserId);
  const signedIn = authorizesCloudCapability(authStatus) && userId !== null;
  const accessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const settledList = useSecretGrantRequestsStore((state) =>
    userId !== null
      ? (state.settledByUserId[userId] ?? NO_SETTLED_REQUESTS)
      : NO_SETTLED_REQUESTS,
  );
  // Stable for the same reason as `useProjectedSecretGrantRequests`.
  return useMemo(() => {
    if (!signedIn) return NO_SETTLED_REQUESTS;
    return settledList.filter((entry) => {
      if (entry.projected === null) return false;
      const envId = entry.environmentId ?? entry.projected.environmentId;
      if (Object.hasOwn(accessById, envId)) {
        return accessById[envId] !== "not-member";
      }
      return entry.projected.teamName === null;
    });
  }, [accessById, settledList, signedIn]);
}
