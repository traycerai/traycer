import { useRef, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { ServiceBotList } from "./service-bot-list";
import {
  botWindowUp,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { taskPanelBotsAndThreads } from "@/components/task-bots/chat-rows";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import {
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import { readActiveEpicIdFromPath } from "@/lib/routes";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { BotService } from "./bot-service";
import {
  useEnvironmentOverrideHostList,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { useNewServiceBot } from "./use-new-service-bot";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";
import { useStatusReadStandsFailed } from "./use-listed-hosts";

/** Picking an existing bot opens its Triggers with adding the service ready. */
export function BotServicePicker(props: {
  readonly service: BotService;
  readonly environmentId: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open || !props.disabled) props.onOpenChange(open);
      }}
    >
      <DialogTrigger ref={trigger} asChild disabled={props.disabled}>
        {props.children}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        {props.open && props.environmentId !== null ? (
          <PickerItems
            service={props.service}
            environmentId={props.environmentId}
            opener={() => trigger.current}
            close={() => props.onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const NO_BOTS: readonly PickableBot[] = [];

interface PickableBot {
  readonly key: ConnectorBotKey;
  /** Its computer, which is the task's where it names none. */
  readonly hostId: string | null;
  readonly name: string;
  readonly appearance: ChatAppearance | null;
}

function PickerItems(props: {
  readonly service: BotService;
  readonly environmentId: string;
  readonly opener: () => HTMLElement | null;
  readonly close: () => void;
}): ReactNode {
  const { service, close } = props;
  const { task, newBotTaskId, bots, startable, loading, hostsFailed } =
    usePickerChoices();
  const editable = useEditableBots(props.environmentId, true);
  const leaveForTask = useLeaveSettingsForTask();
  const busy = useBotSettingsDialogStore(
    (state) => botWindowUp(state.target) !== null,
  );
  const makeNew = useNewServiceBot(service, newBotTaskId, startable);
  function pick(key: ConnectorBotKey): void {
    const opener = props.opener();
    if (opener === null || !service.addToBot(key, opener)) return;
    close();
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (pending !== null)
      leaveForTask(key.taskId, () => settleUsageBotSettings(pending, null));
  }

  // Prefer the open task's current names and computer checks. Other tasks'
  // choices come from the environment's editable bot list.
  const local = bots.map((bot) => ({
    ...bot.key,
    title: bot.name,
    taskTitle: task?.name,
    appearance: bot.appearance ?? undefined,
    disabled: busy,
    onPick: () => pick(bot.key),
  }));
  const others = (editable.data ?? []).filter(
    (bot) =>
      bot.taskId !== task?.id || !task.state?.chatRecordListAuthoritative,
  );
  const known = new Set(local.map(usageBotKey));
  const choices = [
    ...local,
    ...others
      .filter((bot) => !known.has(usageBotKey(bot)))
      .map((bot) => ({
        ...bot,
        disabled: busy,
        onPick: () =>
          pick({
            taskId: bot.taskId,
            botOwnerKey: bot.botOwnerKey,
            botChatId: bot.botChatId,
          }),
      })),
  ];
  return (
    <ServiceBotList
      service="Webhook"
      editableOrder={editable.data}
      bots={choices}
      onNewBot={
        startable.length === 0
          ? null
          : () => {
              close();
              makeNew();
            }
      }
      notice={
        <>
          {loading || editable.isPending ? <MutedAgentSpinner /> : null}
          {hostsFailed ? (
            <p role="status">Couldn’t load the computers.</p>
          ) : null}
          {editable.isError ? (
            <p role="status">
              Couldn't load bots.{" "}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void editable.refetch()}
              >
                Retry
              </Button>
            </p>
          ) : null}
          {!loading &&
          !hostsFailed &&
          editable.isSuccess &&
          choices.length === 0 &&
          startable.length === 0 ? (
            <p>No bots available</p>
          ) : null}
        </>
      }
    />
  );
}

/** What the open task and the environment shown have to offer. */
function usePickerChoices(): {
  readonly task: OpenTask | null;
  /** The task a new bot joins, or null for a new one. */
  readonly newBotTaskId: string | null;
  readonly bots: readonly PickableBot[];
  /**
   * The computers a new bot can start on, best first. None while one that may
   * come before them is still unread, nor while the task is opened.
   */
  readonly startable: readonly string[];
  /** Whether more may still be offered. */
  readonly loading: boolean;
  /** Some of the environment's computers couldn't be read. */
  readonly hostsFailed: boolean;
} {
  const task = useOpenTask();
  const openTaskId = task?.id ?? null;
  // The assistant's task holds one bot.
  const takesNoNewBot = useIsAssistantTask(openTaskId);
  const environment = useEnvironmentOverrideHostList();
  const directory = useHostDirectoryReading(true);
  const thisComputer = useHostScopeFor(WINDOW_HOST_SELECTION).hosts.find(
    ({ isLocalMachine }) => isLocalMachine,
  );
  const here = new Set(environment.hosts.map(({ hostId }) => hostId));
  const taskLoading = task !== null && isTaskLoading(task.state);
  // An answered list still waits for this computer's own status.
  const ownStatusFailed = useStatusReadStandsFailed(
    thisComputer?.hostId ?? null,
  );
  const hostsFailed =
    environment.state === "failed" ||
    (environment.state === "ready" && !environment.complete && ownStatusFailed);
  const loading =
    taskLoading || directory.loading || (!environment.complete && !hostsFailed);
  return {
    task,
    newBotTaskId: takesNoNewBot ? null : openTaskId,
    // A bot whose computer is in another environment would add it there.
    bots: (task === null ? NO_BOTS : ownBots(task)).filter(
      ({ hostId }) => hostId !== null && here.has(hostId),
    ),
    startable: loading
      ? []
      : startableHostIds(environment.hosts, directory.entries),
    loading,
    hostsFailed,
  };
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
  readonly name: string;
  /** Null while the task is still being opened. */
  readonly state: OpenEpicState | null;
  /** The computer that serves it, where a bot that names none is. */
  readonly hostId: string | null;
}

/** The open task, or null when there is none the person can add a bot to. */
function useOpenTask(): OpenTask | null {
  const tab = useEpicCanvasStore((state) =>
    state.activeTabId === null ? null : state.tabsById[state.activeTabId],
  );
  const id = tab?.epicId ?? null;
  const state = useActiveEpicProjection(id);
  const hostId = useActiveEpicHostId(id);
  const shownId = useRouterState({
    select: ({ location }) => readActiveEpicIdFromPath(location.pathname),
  });
  if (!tab) return null;
  // Only the task on screen is being opened. Another tab's may never be.
  if (state === null ? shownId !== id : !mayAddBots(state)) return null;
  return {
    id: tab.epicId,
    name: displayTitle(tab.name, "epic"),
    state,
    hostId,
  };
}

/** The person's own bots in a task, in the order its panel lists them. */
function ownBots(task: OpenTask): readonly PickableBot[] {
  if (task.state === null) return NO_BOTS;
  return taskPanelBotsAndThreads(task.state).flatMap(
    ({ chat, kind, title }) => {
      const key = connectorBotKeyOf(task.id, chat);
      return kind === "bot" && chat.ownedByViewer && key !== null
        ? [
            {
              key,
              hostId: chat.hostId ?? task.hostId,
              name: title,
              appearance: chat.appearance ?? null,
            },
          ]
        : [];
    },
  );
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
