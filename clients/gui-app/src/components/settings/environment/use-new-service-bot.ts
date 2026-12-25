import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { retryHostStatusRead } from "@/components/host/retry-host-status-read";
import { openIntroDraftWithText } from "@/components/task-bots/intro-drafts";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { createTaskBotWithDraft } from "@/lib/bots-in-tasks/start-thread";
import { useActiveEpicProjection } from "@/lib/commands/sources/open/use-active-epic-projection";
import { isEditableRole } from "@/lib/epic-permissions";
import { useHostBinding } from "@/lib/host";
import { readActiveEpicIdFromPath } from "@/lib/routes";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { BotService } from "./bot-service";
import {
  useEnvironmentOverrideHostList,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";
import { useStatusReadStandsFailed } from "./use-listed-hosts";

export interface NewServiceBot {
  /**
   * Whether a computer of the environment is known to take one. "loading"
   * until all have answered: a new bot starts on the best of them.
   */
  readonly read: "loading" | "none" | "failed" | "ready";
  readonly start: () => void;
  /** Reads the computers again after "failed". */
  readonly retry: () => void;
}

/**
 * Starts a new bot in the open task, or in a new task where none is open or
 * the open one takes no second bot, with its first message begun for the
 * service. The bot exists once that message is sent.
 */
export function useNewServiceBot(service: BotService): NewServiceBot {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const leaveForTask = useLeaveSettingsForTask();
  const task = useOpenTask();
  // The assistant's task holds one bot.
  const takesNoNewBot = useIsAssistantTask(task?.id ?? null);
  const taskId = takesNoNewBot ? null : (task?.id ?? null);
  const taskLoading = task !== null && isTaskLoading(task.state);
  const environment = useEnvironmentOverrideHostList();
  const directory = useHostDirectoryReading(true);
  const thisComputer = useHostScopeFor(WINDOW_HOST_SELECTION).hosts.find(
    ({ isLocalMachine }) => isLocalMachine,
  );
  const ownHostId = thisComputer?.hostId ?? null;
  const ownStatusFailed = useStatusReadStandsFailed(ownHostId);
  // An answered list still waits for this computer's own status.
  const hostsFailed =
    environment.state === "failed" ||
    (environment.state === "ready" && ownStatusFailed);
  const hostIds = taskLoading
    ? []
    : startableHostIds(environment.hosts, directory.entries);
  const start = (): void => {
    if (taskId === null) {
      closeSystemOverlay();
      openIntroDraftWithText(navigate, service.ask, hostIds);
      return;
    }
    leaveForTask(taskId, () => undefined);
    createTaskBotWithDraft(taskId, service.ask, hostIds);
  };
  const retry = (): void => {
    environment.retry();
    if (ownStatusFailed && ownHostId !== null)
      retryHostStatusRead(queryClient, binding, ownHostId);
  };
  const loading =
    taskLoading || directory.loading || (!environment.complete && !hostsFailed);
  const read = loading ? "loading" : readOf(hostIds, hostsFailed);
  return { read, start, retry };
}

function readOf(
  hostIds: readonly string[],
  failed: boolean,
): NewServiceBot["read"] {
  if (hostIds.length > 0) return "ready";
  return failed ? "failed" : "none";
}

/**
 * The computers of an environment the person can start a bot on, best first:
 * this one, the other computers, then sandboxes. The directory lists none that
 * is a teammate's own.
 */
function startableHostIds(
  hosts: readonly EnvironmentOverrideHost[],
  directory: readonly HostDirectoryEntry[] | undefined,
): readonly string[] {
  const rank = ({ isThisComputer, kind }: EnvironmentOverrideHost): number => {
    if (isThisComputer) return 0;
    return kind === "computer" ? 1 : 2;
  };
  return hosts
    .filter(({ hostId }) => directory?.some((entry) => entry.hostId === hostId))
    .toSorted((first, second) => rank(first) - rank(second))
    .map(({ hostId }) => hostId);
}

interface OpenTask {
  readonly id: string;
  /** Null while the task is still being opened. */
  readonly state: OpenEpicState | null;
}

/** The open task, or null when there is none the person can add a bot to. */
function useOpenTask(): OpenTask | null {
  const tab = useEpicCanvasStore((state) =>
    state.activeTabId === null ? null : state.tabsById[state.activeTabId],
  );
  const id = tab?.epicId ?? null;
  const state = useActiveEpicProjection(id);
  const shownId = useRouterState({
    select: ({ location }) => readActiveEpicIdFromPath(location.pathname),
  });
  if (!tab) return null;
  // Only the task on screen is being opened. Another tab's may never be.
  if (state === null ? shownId !== id : !mayAddBots(state)) return null;
  return { id: tab.epicId, state };
}

/** Whether the task is the person's to edit, as far as it has answered. */
function mayAddBots(state: OpenEpicState): boolean {
  if (!state.snapshotLoaded && state.snapshotFetchError !== null) return false;
  const role = actingPermissionRole(state);
  return role === null ? !state.snapshotLoaded : isEditableRole(role);
}

function isTaskLoading(state: OpenEpicState | null): boolean {
  return (
    state === null ||
    !state.snapshotLoaded ||
    !(state.chatRecordListAuthoritative || state.chatRecordListFailed)
  );
}
