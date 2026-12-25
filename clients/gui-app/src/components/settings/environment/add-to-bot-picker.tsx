import { useRef, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { taskPanelBotsAndThreads } from "@/components/task-bots/chat-rows";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import {
  useActiveEpicHostId,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { BotService } from "./bot-service";
import { useEnvironmentOverrideHostList } from "./environment-host-controls-model";
import { NewBotItem } from "./new-bot-window";
import { useLeaveSettingsForTask } from "./use-leave-settings-for-task";

/** What heads the bots: the open task's name, or what is being added to them. */
type PickerHeading = "task" | "service";

/**
 * The bots of the open task that a service can be added to. Picking one opens
 * its Triggers with adding the service ready.
 */
export function AddToBotPicker(props: {
  readonly service: BotService;
  readonly heading: PickerHeading;
  readonly align: "start" | "end";
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  /** The one button that opens it. */
  readonly children: ReactNode;
}): ReactNode {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger ref={trigger} asChild disabled={props.disabled}>
        {props.children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={props.align}
        className="w-max max-w-[min(20rem,var(--radix-dropdown-menu-content-available-width))] min-w-52"
      >
        <PickerItems
          service={props.service}
          heading={props.heading}
          opener={() => trigger.current}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface PickableBot {
  readonly key: ConnectorBotKey;
  readonly hostId: string | null;
  readonly name: string;
  readonly appearance: ChatAppearance | null;
}

function PickerItems(props: {
  readonly service: BotService;
  readonly heading: PickerHeading;
  readonly opener: () => HTMLElement | null;
}): ReactNode {
  const { service } = props;
  const task = useOpenTask();
  const heading =
    props.heading === "service" ? service.addTo : (task?.name ?? null);
  return (
    <>
      {heading === null ? null : (
        <DropdownMenuLabel className="wrap-anywhere">
          {heading}
        </DropdownMenuLabel>
      )}
      {task === null ? null : (
        <TaskBots service={service} task={task} opener={props.opener} />
      )}
      <NewBotItem service={service} taskId={task?.id ?? null} />
    </>
  );
}

interface OpenTask {
  readonly id: string;
  readonly name: string;
  readonly state: OpenEpicState;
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
  if (!tab || state === null || !mayAddBots(state)) return null;
  return {
    id: tab.epicId,
    name: displayTitle(tab.name, "epic"),
    state,
    hostId,
  };
}

function TaskBots(props: {
  readonly service: BotService;
  readonly task: OpenTask;
  readonly opener: () => HTMLElement | null;
}): ReactNode {
  const { service, task } = props;
  const environment = useEnvironmentOverrideHostList();
  const leaveForTask = useLeaveSettingsForTask();
  const busy = useBotSettingsDialogStore((state) => state.target !== null);

  function pick(bot: ConnectorBotKey): void {
    const opener = props.opener();
    if (opener === null || !service.addToBot(bot, opener)) return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (pending !== null)
      leaveForTask(bot.taskId, () => settleUsageBotSettings(pending, null));
  }

  /** A bot whose computer is in another environment would add it there. */
  function isHere(bot: PickableBot): boolean {
    const hostId = bot.hostId ?? task.hostId;
    return (
      !environment.complete ||
      environment.hosts.some((host) => host.hostId === hostId)
    );
  }

  return (
    <>
      {ownBots(task.state, task.id)
        .filter(isHere)
        .map((bot) => (
          <DropdownMenuItem
            key={bot.key.botChatId}
            disabled={busy}
            onSelect={() => pick(bot.key)}
          >
            <BotMascot
              chatId={bot.key.botChatId}
              appearance={bot.appearance}
              size="sm"
            />
            <span className="min-w-0 truncate">{bot.name}</span>
          </DropdownMenuItem>
        ))}
      {listLoading(task.state) ? (
        <DropdownMenuItem disabled>
          <MutedAgentSpinner />
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/** The person's own bots in a task, in the order its panel lists them. */
function ownBots(state: OpenEpicState, taskId: string): readonly PickableBot[] {
  return taskPanelBotsAndThreads(state).flatMap(({ chat, kind, title }) => {
    const key = connectorBotKeyOf(taskId, chat);
    return kind === "bot" && chat.ownedByViewer && key !== null
      ? [
          {
            key,
            hostId: chat.hostId,
            name: title,
            appearance: chat.appearance ?? null,
          },
        ]
      : [];
  });
}

/** Whether the task is the person's to edit, as far as it has answered. */
function mayAddBots(state: OpenEpicState): boolean {
  const role = actingPermissionRole(state);
  return role === null ? !state.snapshotLoaded : isEditableRole(role);
}

function listLoading(state: OpenEpicState): boolean {
  return (
    !state.chatRecordListFailed &&
    !(state.snapshotLoaded && state.chatRecordListAuthoritative)
  );
}
