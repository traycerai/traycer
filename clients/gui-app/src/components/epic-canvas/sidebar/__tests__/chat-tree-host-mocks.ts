/**
 * The host-hook stubs the chat tree reads, as `vi.mock` factories. Kept apart
 * from `chat-tree-test-support` because a factory runs while the tree itself
 * is still importing, and must not import the tree back.
 */
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostReachabilityStatus } from "@/hooks/agent/use-host-reachability";
import type { HostKind } from "@traycer-clients/shared/host-client/host-directory";

const USER_ID = "user-1";

interface MockCloudList {
  readonly chats: readonly CloudChatSummaryV16[];
  readonly sharingDefault?: "task" | "private";
}

const EMPTY_CLOUD_LIST: MockCloudList = { chats: [] };
const cloudList: { current: MockCloudList } = { current: EMPTY_CLOUD_LIST };
const ownerReachability: {
  status: HostReachabilityStatus;
  hostLabel: string;
  hostKind: HostKind;
} = { status: "reachable", hostLabel: "This machine", hostKind: "local" };

export function setOwnerReachability(
  status: HostReachabilityStatus,
  hostLabel: string | undefined,
  hostKind: HostKind | undefined,
): void {
  ownerReachability.status = status;
  ownerReachability.hostLabel = hostLabel ?? "This machine";
  ownerReachability.hostKind = hostKind ?? "local";
}

/**
 * The cloud chats `useCloudChatList` answers with. The answer keeps its
 * identity between renders, as a settled query's data does.
 */
export function setCloudChats(chats: readonly CloudChatSummaryV16[]): void {
  cloudList.current = { chats };
}

/**
 * The task's sharing default on that answer, which a list states only for a
 * supported personal task. Call after `setCloudChats`, which clears it.
 */
export function setCloudSharingDefault(value: "task" | "private"): void {
  cloudList.current = { ...cloudList.current, sharingDefault: value };
}

/** `vi.mock` factories for the host hooks the tree reads. */
type Importer<T> = () => Promise<T>;

export async function hostClientForHostIdMock(
  importOriginal: Importer<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >,
) {
  const actual = await importOriginal();
  return { ...actual, useHostClientForHostId: () => null };
}

export const taskHostsViewMock = {
  useTaskHostsView: () => ({ kind: "none" as const }),
};

const OWNER_PR_REFERENCES = Object.freeze({
  references: [],
  isPending: false,
  error: false,
  sendRefresh: () => undefined,
});

export const ownerPrReferencesMock = {
  useOwnerListPrReferences: () => OWNER_PR_REFERENCES,
};

export async function notificationIndicatorsMock(
  importOriginal: Importer<
    typeof import("@/hooks/notifications/use-fleet-notification-indicators")
  >,
) {
  const actual = await importOriginal();
  return { ...actual, useFleetNotificationIndicators: () => [] };
}

export async function hostReachabilityMock(
  importOriginal: Importer<
    typeof import("@/hooks/agent/use-host-reachability")
  >,
) {
  const actual = await importOriginal();
  return {
    ...actual,
    useHostReachability: () => ({
      status: ownerReachability.status,
      hostLabel: ownerReachability.hostLabel,
      unavailability: null,
      basis: "directory" as const,
      hostKind: ownerReachability.hostKind,
    }),
  };
}

export async function cloudChatQueriesMock(
  importOriginal: Importer<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >,
) {
  const actual = await importOriginal();
  return {
    ...actual,
    useCloudChatList: () => ({
      data: cloudList.current,
      isError: false,
      isPending: false,
      isFetching: false,
      isSuccess: true,
      isEnabled: true,
    }),
    useCloudChatPayload: () => ({ data: undefined, isError: false }),
    useCloudChatViewerId: () => USER_ID,
  };
}

const runningAgents = { ids: [] as readonly string[] };

/** Marks these chats as having a turn in progress, as awareness would. */
export function setRunningChats(ids: readonly string[]): void {
  runningAgents.ids = ids;
}

/** The activity tiers a task's agents report, from `setRunningChats`. */
export async function epicSelectorsMock(
  importOriginal: Importer<typeof import("@/lib/epic-selectors")>,
) {
  const actual = await importOriginal();
  const tiers = (): ReadonlyMap<string, "turn" | "background"> =>
    new Map(runningAgents.ids.map((id) => [id, "turn" as const]));
  return {
    ...actual,
    useEpicAgentActivityTiers: tiers,
    useRegisteredEpicAgentActivityTiers: tiers,
  };
}
