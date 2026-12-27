import { useState, type ComponentProps, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { taskBotRows } from "@/components/task-bots/message-bot-about-chat";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { useEpicStore } from "@/hooks/use-epic-store";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import type { OfferedPlace } from "@/lib/chat-role-change/supported-changes";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** With more bots than this the list has a search. */
const BOTS_WITHOUT_SEARCH = 8;
const FIND_A_BOT = "Find a bot";

interface ChangeToProps {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly offered: readonly OfferedPlace[];
  readonly onChoose: (place: ChatRolePlace) => void;
}

/** A button and its list of what the chat can become. */
export function ChangeTo(
  props: ChangeToProps & {
    /** Takes the press instead of the list, `null` when the list opens. */
    readonly onPressInstead: (() => void) | null;
    /** The button. */
    readonly children: ReactNode;
  },
): ReactNode {
  const { epicId, chat, offered, onPressInstead } = props;
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && onPressInstead !== null) onPressInstead();
        else setOpen(next);
      }}
    >
      <PopoverTrigger asChild>{props.children}</PopoverTrigger>
      <ChangeToContent
        epicId={epicId}
        chat={chat}
        offered={offered}
        onChoose={(place) => {
          setOpen(false);
          props.onChoose(place);
        }}
        align="end"
      />
    </Popover>
  );
}

/** The list, for a popover that stands open at a button or elsewhere. */
export function ChangeToContent({
  epicId,
  chat,
  offered,
  onChoose,
  ...place
}: ChangeToProps &
  Pick<
    ComponentProps<typeof PopoverContent>,
    "align" | "side" | "onCloseAutoFocus"
  >): ReactNode {
  const name = displayTitle(chat.title, chat.chatKind ?? "chat");
  return (
    <PopoverContent
      {...place}
      layout="bare"
      aria-label={`Change ${name} to`}
      className="w-[min(90vw,20rem)]"
      onOpenAutoFocus={focusList}
    >
      <p className="flex min-w-0 px-3 pt-2.5 font-semibold whitespace-pre">
        <span className="shrink-0">Change </span>
        <TruncatedTextWithTooltip text={name} className="truncate" />
        <span className="shrink-0"> to</span>
      </p>
      <ChangeToList
        epicId={epicId}
        chat={chat}
        offered={offered}
        onChoose={onChoose}
      />
    </PopoverContent>
  );
}

/** Without a search nothing in the list takes the focus by itself. */
function focusList(event: Event): void {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const list = event.currentTarget.querySelector("[cmdk-root]");
  if (!(list instanceof HTMLElement)) return;
  if (list.querySelector("input") !== null) {
    declineListSearchAutoFocus(event);
    return;
  }
  event.preventDefault();
  list.focus();
}

function ChangeToList(props: ChangeToProps): ReactNode {
  const { chat, offered, onChoose } = props;
  const [search, setSearch] = useState("");
  const order = useTaskBotOrder(props.epicId);
  const state = useEpicStore((all) => all);
  const isBot = chat.chatKind === "bot";
  const worksFor = isBot
    ? null
    : owningBotId(state.chats.byId, chat.id, taskChatCensus(state));
  const bots = offered.includes("agent")
    ? ownBotsInOrder(
        taskBotRows(state).filter(
          (bot) =>
            bot.id !== chat.id &&
            bot.chatKind === "bot" &&
            bot.ownedByViewer &&
            !bot.pendingMove,
        ),
        (bot) => bot.id,
        order,
      )
    : [];
  const hasSearch = bots.length > BOTS_WITHOUT_SEARCH;
  const wanted = hasSearch ? search.trim().toLowerCase() : "";
  const found = bots.filter((bot) =>
    displayTitle(bot.title, "bot").toLowerCase().includes(wanted),
  );
  return (
    <Command
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      label={FIND_A_BOT}
      // It takes the focus itself without a search: its selected entry shows it.
      className="outline-none"
    >
      {hasSearch ? (
        <CommandInput
          placeholder={FIND_A_BOT}
          value={search}
          onValueChange={setSearch}
        />
      ) : null}
      <CommandList label="Change to">
        {wanted === "" && (isBot || offered.includes("bot")) ? (
          <CommandGroup>
            <CommandItem
              value="own"
              data-checked={isBot}
              onSelect={() => {
                if (!isBot) onChoose({ kind: "bot" });
              }}
            >
              <Bot aria-hidden className="text-muted-foreground" />A bot of its
              own
            </CommandItem>
          </CommandGroup>
        ) : null}
        {found.length > 0 ? (
          <CommandGroup heading="A worker of">
            {found.map((bot) => (
              <BotItem
                key={bot.id}
                bot={bot}
                chatHostId={chat.hostId}
                isHere={bot.id === worksFor}
                onChoose={onChoose}
              />
            ))}
          </CommandGroup>
        ) : null}
        <CommandEmpty>No bots found.</CommandEmpty>
      </CommandList>
    </Command>
  );
}

function BotItem(props: {
  readonly bot: TaskChatRow;
  readonly chatHostId: string | null;
  /** The chat works for this bot now. */
  readonly isHere: boolean;
  readonly onChoose: (place: ChatRolePlace) => void;
}): ReactNode {
  const { bot, isHere } = props;
  return (
    <CommandItem
      value={`bot:${bot.id}`}
      data-checked={isHere}
      disabled={bot.hostId !== props.chatHostId}
      onSelect={() => {
        if (!isHere) props.onChoose({ kind: "agent", botChatId: bot.id });
      }}
    >
      <BotMascot
        chatId={bot.id}
        appearance={bot.appearance ?? null}
        taskId={null}
        size="xs"
      />
      <TruncatedTextWithTooltip
        text={displayTitle(bot.title, "bot")}
        className="min-w-0 grow truncate"
      />
      {bot.hostId === null || bot.hostId === props.chatHostId ? null : (
        <OtherComputer hostId={bot.hostId} />
      )}
    </CommandItem>
  );
}

function OtherComputer(props: { readonly hostId: string }): ReactNode {
  return (
    <span className="max-w-1/2 shrink-0 truncate text-ui-xs">
      {useComputerName(props.hostId)}
    </span>
  );
}
