import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { OpenAssistantResponse } from "@traycer/protocol/host/epic/open-assistant";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { epicCollaboratorsQueryScope } from "@/hooks/epics/epic-collaborators-query-key";
import {
  projectCollaborators,
  type UseEpicCollaboratorsQueryResult,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import type { MentionFlowStep } from "@/lib/composer/mentions";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostAsleep } from "@/lib/host/asleep-sandbox-context";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ComposerPickerStore } from "./composer-picker-store";
import { tracyMentionEntry } from "./task-bot-mention-entries";

const EMPTY_OPEN_ASSISTANT_PARAMS: Readonly<Record<string, never>> = {};

export interface TracyMentionLookupResult {
  readonly entry: EpicChatMentionEntry | null;
  readonly loading: boolean;
  readonly fetching: boolean;
}

interface EligibleTracyTarget {
  readonly userId: string;
  readonly assistantTaskId: string;
  readonly hostId: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
}

function stepShowsTracy(active: boolean, step: MentionFlowStep): boolean {
  return active && (step.kind === "root" || step.providerId === "bots");
}

/**
 * Whether `epic.listCollaborators` has settled cleanly and proves a person owns
 * the task: not fetching, not errored, no owning team, and a direct owner row.
 */
export function isPersonalTaskCollaborators(
  collaborators: Pick<
    UseEpicCollaboratorsQueryResult,
    "data" | "isFetching" | "isError"
  >,
): boolean {
  return (
    !collaborators.isFetching &&
    !collaborators.isError &&
    collaborators.data !== undefined &&
    collaborators.data.ownerTeam === null &&
    collaborators.data.directUsers.some((user) => user.role === "owner")
  );
}

function eligibleTracyTarget(
  args: TracyMentionEntryArgs & {
    readonly userId: string | null;
    readonly assistantTaskId: string | null;
  },
): EligibleTracyTarget | null {
  if (
    !stepShowsTracy(args.active, args.step) ||
    !args.personalTask ||
    !args.cloudAuthorized ||
    !args.tracyEnabled ||
    args.currentEpicId === null ||
    args.userId === null ||
    args.assistantTaskId === null ||
    args.hostId === null ||
    args.hostClient === null ||
    args.currentEpicId === args.assistantTaskId
  ) {
    return null;
  }
  return {
    userId: args.userId,
    assistantTaskId: args.assistantTaskId,
    hostId: args.hostId,
    hostClient: args.hostClient,
  };
}

function hasFoundAssistantTask(
  taskId: string | null,
  data: GetTaskContextsResponse | undefined,
): boolean {
  return taskId !== null && isFoundTaskContext(data?.tasks[taskId]);
}

function resolvedTracyEntry(
  taskExists: boolean,
  targetTaskId: string | null,
  openData: OpenAssistantResponse | undefined,
): EpicChatMentionEntry | null {
  if (!taskExists || openData === undefined || openData.epicId !== targetTaskId)
    return null;
  return tracyMentionEntry(openData.epicId, openData.botChatId);
}

interface TracyMentionEntryArgs {
  readonly pickerStore: ComposerPickerStore;
  readonly active: boolean;
  readonly step: MentionFlowStep;
  readonly currentEpicId: string | null;
  readonly handle: OpenEpicStoreHandle | null;
  readonly personalTask: boolean;
  readonly tracyEnabled: boolean;
  readonly refetchCollaborators:
    | UseEpicCollaboratorsQueryResult["query"]["refetch"]
    | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly cloudAuthorized: boolean;
}

function useActiveTracyTarget(
  args: TracyMentionEntryArgs,
  userId: string | null,
  assistantTaskId: string | null,
): EligibleTracyTarget | null {
  const candidate = eligibleTracyTarget({ ...args, userId, assistantTaskId });
  const checkedHostId = candidate?.hostId ?? null;
  const onTeamComputer = useHostOwnerTeamId(checkedHostId) !== null;
  const asleep = useHostAsleep(checkedHostId);
  return !onTeamComputer && !asleep ? candidate : null;
}

function useTracyConfirmPick(
  args: TracyMentionEntryArgs,
  assistantTaskId: string | null,
): void {
  const { pickerStore, refetchCollaborators } = args;
  useEffect(() => {
    if (
      !args.cloudAuthorized ||
      args.currentEpicId === null ||
      assistantTaskId === null ||
      args.hostId === null ||
      args.hostClient === null ||
      refetchCollaborators === null
    )
      return;
    let live = true;
    pickerStore.getState().setConfirmPick((item) => {
      if (
        item.kind !== "mention" ||
        item.entry.action.kind !== "complete" ||
        item.entry.action.mention.contextType !== "chat" ||
        item.entry.action.mention.epicId !== assistantTaskId
      )
        return null;
      return refetchCollaborators().then(
        (res) =>
          live &&
          !res.isError &&
          res.data !== undefined &&
          isPersonalTaskCollaborators({
            data: projectCollaborators(res.data.collaborators),
            isFetching: false,
            isError: false,
          }),
      );
    });
    return () => {
      live = false;
      pickerStore.getState().setConfirmPick(null);
    };
  }, [
    pickerStore,
    args.currentEpicId,
    assistantTaskId,
    args.hostId,
    args.hostClient,
    args.cloudAuthorized,
    refetchCollaborators,
  ]);
}

function usePermissionRevisionRefetch(
  args: TracyMentionEntryArgs,
  userId: string | null,
): void {
  const { handle, refetchCollaborators } = args;
  const openHandle =
    args.active &&
    args.tracyEnabled &&
    args.cloudAuthorized &&
    handle !== null &&
    handle.epicId === args.currentEpicId
      ? handle
      : null;
  const queryClient = useQueryClient();
  const collaboratorsHash = useHostQueryEntryHash({
    client: openHandle !== null ? args.hostClient : null,
    ...epicCollaboratorsQueryScope(openHandle?.epicId ?? "", userId ?? ""),
  });
  useEffect(() => {
    if (openHandle === null || refetchCollaborators === null) return;
    let seen = openHandle.store.getState().permissionRevision;
    return openHandle.store.subscribe((state) => {
      if (state.permissionRevision === seen) return;
      seen = state.permissionRevision;
      void queryClient
        .getQueryCache()
        .get(collaboratorsHash)
        ?.cancel({ silent: true });
      void refetchCollaborators();
    });
  }, [openHandle, refetchCollaborators, queryClient, collaboratorsHash]);
}

/**
 * Resolves the signed-in person's Tracy as an `@`-menu Bots entry without ever
 * creating her or showing an error toast: reads existence first via
 * `epic.getTaskContexts`, then `epic.openAssistant`, cached per person & host.
 */
export function useTracyMentionEntry(
  args: TracyMentionEntryArgs,
): TracyMentionLookupResult {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const assistantTaskId = useAssistantTaskId();
  useTracyConfirmPick(args, assistantTaskId);
  usePermissionRevisionRefetch(args, userId);
  const target = useActiveTracyTarget(args, userId, assistantTaskId);
  const targetTaskId = target?.assistantTaskId ?? null;
  const targetUserId = target?.userId ?? null;

  const taskParams = useMemo(
    () => ({ taskIds: targetTaskId === null ? [] : [targetTaskId] }),
    [targetTaskId],
  );
  const cacheKeyIdentity = useMemo(
    () => (targetUserId === null ? undefined : [targetUserId]),
    [targetUserId],
  );
  const taskQuery = useHostQuery<HostRpcRegistry, "epic.getTaskContexts">({
    client: target?.hostClient ?? null,
    method: "epic.getTaskContexts",
    params: taskParams,
    cacheKeyIdentity,
    preflight: cloudVerdictPreflight("epic.getTaskContexts"),
    options: {
      enabled: target !== null,
      staleTime: (query) =>
        hasFoundAssistantTask(targetTaskId, query.state.data) ? Infinity : 0,
      gcTime: Infinity,
      retry: false,
    },
  });

  const taskExists = hasFoundAssistantTask(targetTaskId, taskQuery.data);
  const openAssistantQuery = useHostQuery<
    HostRpcRegistry,
    "epic.openAssistant"
  >({
    client: taskExists ? (target?.hostClient ?? null) : null,
    method: "epic.openAssistant",
    params: EMPTY_OPEN_ASSISTANT_PARAMS,
    cacheKeyIdentity,
    preflight: cloudVerdictPreflight("epic.openAssistant"),
    options: {
      enabled: taskExists,
      staleTime: (query) => (query.state.data !== undefined ? Infinity : 0),
      gcTime: Infinity,
      retry: false,
    },
  });

  const entry = useMemo(
    () => resolvedTracyEntry(taskExists, targetTaskId, openAssistantQuery.data),
    [openAssistantQuery.data, targetTaskId, taskExists],
  );
  const active = target !== null;
  return {
    entry,
    loading:
      active &&
      (taskQuery.isLoading || (taskExists && openAssistantQuery.isLoading)),
    fetching:
      active &&
      (taskQuery.isFetching || (taskExists && openAssistantQuery.isFetching)),
  };
}
