import type { ReactNode } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import type { GitlabWrite } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { BotEditorOverlay } from "../../bot-editor-overlay";
import {
  usePlaceLevelLines,
  type PlaceLevelLines,
} from "../listening/place-level-lines";
import { ChannelTitle } from "../channel-row";
import { ChannelSubmenu } from "../channel-submenu";
import {
  ALL_PROJECTS,
  PROJECT_OFF_NOTE,
  firstOf,
  gitlabMissingLine,
  unconnectedMentions,
  type GitlabBot,
  type GitlabConnection,
} from "./gitlab-channel-model";
import type { GitlabChannel } from "./use-gitlab-channel";
import type { GitlabTrigger, GitlabTriggers } from "./use-gitlab-triggers";

interface GitlabPanelProps {
  readonly channel: GitlabChannel;
  readonly connection: GitlabConnection | null;
  readonly bot: GitlabBot;
  /** The bot's name in Traycer. */
  readonly name: string;
  readonly triggers: GitlabTriggers;
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
}

/** What starts the bot on GitLab. Each choice applies at once. */
export function GitlabPanel(props: GitlabPanelProps): ReactNode {
  const { anchor, onClose } = props;
  const phone = useBotEditorSheet();
  const title = <ChannelTitle provider="gitlab" />;
  if (phone)
    return (
      <BotEditorOverlay title={title} onClose={onClose}>
        <div className="-mx-4 min-h-0 min-w-0 overflow-y-auto">
          <PanelRows {...props} />
        </div>
      </BotEditorOverlay>
    );
  if (anchor === null) return null;
  return (
    <ChannelSubmenu
      anchor={anchor}
      name="GitLab"
      title={title}
      footer={null}
      onClose={onClose}
    >
      <div className="-m-3">
        <PanelRows {...props} />
      </div>
    </ChannelSubmenu>
  );
}

/** A value's button, tall enough for a finger in the phone's sheet. */
function usePanelButtonSize(): "default-touch" | "xs" {
  return useBotEditorSheet() ? "default-touch" : "xs";
}

export function GitlabTriggersFailed({
  triggers,
}: {
  readonly triggers: GitlabTriggers;
}): ReactNode {
  return triggers.read === "failed" ? (
    <div className="flex items-center gap-2 px-3.5 py-3">
      <span role="alert" className="text-ui-xs text-destructive">
        Couldn't load Triggers.
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={triggers.retryRead}
      >
        Retry
      </Button>
    </div>
  ) : null;
}

function PanelRows(props: GitlabPanelProps): ReactNode {
  const { channel, connection, bot, name, triggers } = props;
  const { writes, editable } = channel;
  const locked = !editable || writes.holder !== null;
  const shown = new Set(bot.missing.map(({ projectId }) => projectId));
  if (bot.names.length > 1) {
    for (const name of bot.names) {
      if (name.scope === "project") shown.add(name.scopeId);
    }
  }
  const { lines, failure, others } = usePlaceLevelLines(
    channel.bot,
    "gitlab",
    locked,
    shown,
  );
  const save = (write: GitlabWrite): void => {
    void writes.write(write).then((failure) => {
      if (failure !== null) toast.error("Couldn't save");
    });
  };
  const adding = writes.holder === "add";
  const size = usePanelButtonSize();
  return (
    <>
      <div className="flex min-w-0 flex-col divide-y">
        <GitlabTriggersFailed triggers={triggers} />
        {triggers.rows.map((trigger) => (
          <TriggerRow
            key={trigger.id}
            bot={channel.bot}
            name={name}
            trigger={trigger}
            disabled={locked || !triggers.supportsPause}
            onPaused={(paused) =>
              save({
                op: "pause",
                bindingId: trigger.id,
                updatedAt: trigger.updatedAt,
                paused,
              })
            }
          />
        ))}
        <div className="flex min-w-0 flex-col">
          <PanelRow
            title="Mentions"
            detail={
              <Receiver bot={channel.bot} receiverChatId={null} name={name}>
                {unconnectedMentions(bot).length === 0 ? null : (
                  <span className="text-warning-foreground">
                    <Button
                      type="button"
                      variant="plain-link"
                      size="inline-xs"
                      onClick={channel.openConnectors}
                    >
                      {PROJECT_OFF_NOTE}
                    </Button>
                  </span>
                )}
              </Receiver>
            }
          >
            <MentionPlaces
              bot={bot}
              connection={connection}
              disabled={locked}
              onChoose={(scopes) => save({ op: "mentions", scopes })}
            />
          </PanelRow>
          <Names names={bot.names} lines={lines} />
          {failure}
          <ul className="divide-y empty:hidden">{others}</ul>
        </div>
        {bot.missing.map(({ projectId, label, reason }) => (
          <PanelRow
            key={projectId}
            title={label}
            detail={
              <Receiver bot={channel.bot} receiverChatId={null} name={name}>
                <span className="text-warning-foreground">
                  {gitlabMissingLine(reason)}
                </span>
              </Receiver>
            }
          >
            {lines.get(projectId)?.select}
            <Button
              type="button"
              variant="outline"
              size={size}
              disabled={
                locked || connection === null || connection.state === "ended"
              }
              onClick={() => save({ op: "add" })}
            >
              Try again
              {adding ? <MutedAgentSpinner /> : null}
            </Button>
          </PanelRow>
        ))}
      </div>
      <People bot={channel.bot} locked={!editable} />
    </>
  );
}

/** The bot's name in each place, once it has more than one. */
function Names(props: {
  readonly names: GitlabBot["names"];
  readonly lines: PlaceLevelLines;
}): ReactNode {
  if (props.names.length < 2) return null;
  return (
    <>
      <h3 className="px-3.5 pt-1 text-ui-xs font-medium text-muted-foreground">
        Names
      </h3>
      <div className="flex min-w-0 flex-col divide-y">
        {props.names.map(({ scope, scopeId, scopeLabel, username }) => (
          <div
            key={`${scope}:${scopeId}`}
            className="flex min-w-0 flex-wrap items-center gap-2.5 px-3.5 py-2.5 text-ui-sm"
          >
            <span className="min-w-0 flex-1 truncate">{scopeLabel}</span>
            {scope === "project" ? props.lines.get(scopeId)?.select : null}
            <CopyName handle={`@${username}`} />
          </div>
        ))}
      </div>
    </>
  );
}

/** Both parts draw nothing for someone who may not read them. */
function People(props: {
  readonly bot: ConnectorBotKey;
  readonly locked: boolean;
}): ReactNode {
  const { bot, locked } = props;
  return (
    <div className="flex min-w-0 flex-col border-t px-3.5 empty:hidden">
      <BotServiceAudience bot={bot} provider="gitlab" locked={locked} />
      <BotKnownPeople bot={bot} provider="gitlab" locked={locked} />
    </div>
  );
}

function PanelRow(props: {
  readonly title: string;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui-sm font-medium">{props.title}</span>
        {props.detail}
      </div>
      {props.children}
    </div>
  );
}

function receiverLabel(
  isBot: boolean,
  name: string,
  role: "bot" | "agent" | "thread" | "artifact-chat" | null,
  title: string,
): string {
  if (isBot) return name;
  if (role === null) return "Another chat";
  if (role === "thread") return "A Traycer thread";
  return displayTitle(title, role === "bot" ? "bot" : "agent");
}

/** Who a row starts, then whatever the row adds to it. */
function Receiver(props: {
  readonly bot: ConnectorBotKey;
  readonly receiverChatId: string | null;
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  const { bot, receiverChatId, name, children } = props;
  const chatId = receiverChatId ?? bot.botChatId;
  const isBot = receiverChatId === null || chatId === bot.botChatId;
  const role = useMaybeEpicStore((state) => taskChatRole(state, chatId), null);
  const chat = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, chatId),
    null,
  );
  const label = receiverLabel(isBot, name, role, chat?.title ?? "");
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <span aria-hidden className="flex shrink-0">
        <TaskChatMark
          chat={{ chatId, ownerUserId: null, hostId: null }}
          className="size-3.5"
          fallback={
            isBot ? (
              <BotMascot
                chatId={bot.botChatId}
                appearance={chat?.appearance ?? null}
                taskId={bot.taskId}
                size={14}
              />
            ) : null
          }
          mascotSize={14}
        />
      </span>
      <span className="min-w-0 truncate">
        {label}
        {children === null ? null : <> · {children}</>}
      </span>
    </span>
  );
}

function TriggerRow(props: {
  readonly bot: ConnectorBotKey;
  readonly name: string;
  readonly trigger: GitlabTrigger;
  readonly disabled: boolean;
  readonly onPaused: (paused: boolean) => void;
}): ReactNode {
  const { trigger, onPaused } = props;
  const { label, place, paused, receiverChatId } = trigger;
  return (
    <PanelRow
      title={label}
      detail={
        <Receiver
          bot={props.bot}
          receiverChatId={receiverChatId}
          name={props.name}
        >
          {place}
        </Receiver>
      }
    >
      <ValueMenu
        label={label}
        shown={paused ? "Paused" : "On"}
        value={paused ? "paused" : "on"}
        choices={[
          { value: "on", label: "On" },
          { value: "paused", label: "Paused" },
        ]}
        disabled={props.disabled}
        onChoose={(value) => onPaused(value === "paused")}
      />
    </PanelRow>
  );
}

const ALL = "all";

function MentionPlaces(props: {
  readonly bot: GitlabBot;
  readonly connection: GitlabConnection | null;
  readonly disabled: boolean;
  readonly onChoose: (scopes: "all" | [string]) => void;
}): ReactNode {
  const { bot, connection, onChoose } = props;
  const { mentions } = bot;
  const everywhere = mentions === "all";
  return (
    <ValueMenu
      label="Mentions"
      shown={
        everywhere ? ALL_PROJECTS : firstOf(mentions.map(({ label }) => label))
      }
      value={
        everywhere ? ALL : mentions.map(({ projectId }) => projectId).join(" ")
      }
      choices={[
        { value: ALL, label: ALL_PROJECTS },
        ...(connection?.projects.connected ?? []).map(({ id, label }) => ({
          value: id,
          label,
        })),
      ]}
      disabled={props.disabled}
      onChoose={(value) => onChoose(value === ALL ? ALL : [value])}
    />
  );
}

/** A row's value, and the choices it opens. */
function ValueMenu(props: {
  readonly label: string;
  readonly shown: string;
  readonly value: string;
  readonly choices: readonly {
    readonly value: string;
    readonly label: string;
  }[];
  readonly disabled: boolean;
  readonly onChoose: (value: string) => void;
}): ReactNode {
  const { shown, value, onChoose } = props;
  const size = usePanelButtonSize();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={size}
          className="max-w-1/2"
          aria-label={`${props.label}: ${shown}`}
          disabled={props.disabled}
        >
          <span className="truncate">{shown}</span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-36">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChoose(next);
          }}
        >
          {props.choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.value} value={choice.value}>
              {choice.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CopyName(props: { readonly handle: string }): ReactNode {
  const { handle } = props;
  const size = usePanelButtonSize();
  const { copied, copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      aria-label={copied ? "Copied" : `Copy ${handle}`}
      onClick={() => copy(handle)}
    >
      {handle}
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
    </Button>
  );
}
