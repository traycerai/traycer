import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { OpenAssistantResponse } from "@traycer/protocol/host/epic/open-assistant";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import type { MentionFlowStep } from "@/lib/composer/mentions";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostAsleep } from "@/lib/host/asleep-sandbox-context";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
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
 * Whether `epic.listCollaborators` proves a person owns the task: a direct user
 * holds the `owner` role and no owning team is set. Unanswered, errored,
 * refused, team-owned, and owner-less answers (including older hosts that omit
 * `environmentId` on a team owner row) all return `false`.
 */
export function isPersonalTaskCollaborators(
  collaborators: EpicCollaboratorsView | undefined,
): boolean {
  return (
    collaborators !== undefined &&
    collaborators.ownerTeam === null &&
    collaborators.directUsers.some((user) => user.role === "owner")
  );
}

function eligibleTracyTarget(args: {
  readonly active: boolean;
  readonly step: MentionFlowStep;
  readonly currentEpicId: string | null;
  readonly personalTask: boolean;
  readonly cloudAuthorized: boolean;
  readonly tracyEnabled: boolean;
  readonly userId: string | null;
  readonly assistantTaskId: string | null;
  readonly hostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}): EligibleTracyTarget | null {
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

function useActiveTracyTarget(args: {
  readonly active: boolean;
  readonly step: MentionFlowStep;
  readonly currentEpicId: string | null;
  readonly personalTask: boolean;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly cloudAuthorized: boolean;
}): EligibleTracyTarget | null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const assistantTaskId = useAssistantTaskId();
  const tracyEnabled = useSettingsStore((state) => state.tracyEnabled);
  const candidate = eligibleTracyTarget({
    ...args,
    userId,
    assistantTaskId,
    tracyEnabled,
  });
  const checkedHostId = candidate?.hostId ?? null;
  const onTeamComputer = useHostOwnerTeamId(checkedHostId) !== null;
  const asleep = useHostAsleep(checkedHostId);
  return !onTeamComputer && !asleep ? candidate : null;
}

/**
 * Resolves the signed-in person's Tracy as an `@`-menu Bots entry without ever
 * creating her or showing an error toast: reads existence first via
 * `epic.getTaskContexts`, then `epic.openAssistant`, cached per person & host.
 */
export function useTracyMentionEntry(args: {
  readonly active: boolean;
  readonly step: MentionFlowStep;
  readonly currentEpicId: string | null;
  readonly personalTask: boolean;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly cloudAuthorized: boolean;
}): TracyMentionLookupResult {
  const target = useActiveTracyTarget(args);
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
