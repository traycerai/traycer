import { useState, type ReactNode } from "react";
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
import { countOf } from "@/lib/task-bots/bot-rules-copy";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** With more bots than this the list has a search. */
const BOTS_WITHOUT_SEARCH = 8;
const FIND_A_BOT = "Find a bot";

/** A chat the list is for. */
export interface OfferedChat {
  readonly chat: ChatProjection;
  /** `null` when its computer is off, so that its row says that instead. */
  readonly offered: readonly OfferedPlace[] | null;
}

interface ListProps {
  readonly epicId: string;
  /** At least one. */
  readonly chats: readonly OfferedChat[];
  readonly onChoose: (place: ChatRolePlace) => void;
}

interface TriggerProps {
  /** Takes the press instead of the list, `null` when the list opens. */
  readonly onPressInstead: (() => void) | null;
  /** The button. */
  readonly children: ReactNode;
}

/** A button and its list of what the chat can become. */
export function ChangeTo({
  chat,
  offered,
  ...props
}: Omit<ListProps, "chats"> &
  TriggerProps & {
    readonly chat: ChatProjection;
    readonly offered: readonly OfferedPlace[];
  }): ReactNode {
  const name = displayTitle(chat.title, chat.chatKind ?? "chat");
  return (
    <ListAtButton
      {...props}
      chats={[{ chat, offered }]}
      name={name}
      title={
        <>
          <span className="shrink-0">Change </span>
          <TruncatedTextWithTooltip text={name} className="truncate" />
          <span className="shrink-0"> to</span>
        </>
      }
    />
  );
}

/** A button and its list of what all the chats can become together. */
export function ChangeChatsTo(props: ListProps & TriggerProps): ReactNode {
  const name = countOf(props.chats.length, "chat");
  return <ListAtButton {...props} name={name} title={`Change ${name} to`} />;
}

function ListAtButton(
  props: ListProps &
    TriggerProps & { readonly name: string; readonly title: ReactNode },
): ReactNode {
  const { onPressInstead } = props;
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
      <PopoverContent
        align="end"
        layout="bare"
        aria-label={`Change ${props.name} to`}
        className="w-[min(90vw,20rem)]"
        onOpenAutoFocus={focusList}
      >
        <p className="flex min-w-0 px-3 pt-2.5 font-semibold whitespace-pre">
          {props.title}
        </p>
        <ChangeToList
          epicId={props.epicId}
          chats={props.chats}
          onChoose={(place) => {
            setOpen(false);
            props.onChoose(place);
          }}
        />
      </PopoverContent>
    </Popover>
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

function ChangeToList(props: ListProps): ReactNode {
  const { chats, onChoose } = props;
  const [search, setSearch] = useState("");
  const order = useTaskBotOrder(props.epicId);
  const state = useEpicStore((all) => all);
  const several = chats.length > 1;
  const areBots = chats.every(({ chat }) => chat.chatKind === "bot");
  const canBeBots = chats.every(
    ({ chat, offered }) =>
      chat.chatKind === "bot" || (offered?.includes("bot") ?? true),
  );
  const bots = ownBotsInOrder(
    botsToWorkFor(state, chats),
    ({ bot }) => bot.id,
    order,
  );
  if (several && !canBeBots && bots.every(({ isElsewhere }) => isElsewhere))
    return (
      <p className="px-3 pt-1 pb-2.5 text-muted-foreground">
        These chats cannot be changed together.
      </p>
    );
  const hasSearch = bots.length > BOTS_WITHOUT_SEARCH;
  const wanted = hasSearch ? search.trim().toLowerCase() : "";
  const found = bots.filter(({ bot }) =>
    displayTitle(bot.title, "bot").toLowerCase().includes(wanted),
  );
  return (
    <Command
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      label={FIND_A_BOT}
    >
      {hasSearch ? (
        <CommandInput
          placeholder={FIND_A_BOT}
          value={search}
          onValueChange={setSearch}
        />
      ) : null}
      <CommandList label="Change to">
        {wanted === "" && canBeBots ? (
          <CommandGroup>
            <CommandItem
              value="own"
              data-checked={areBots}
              onSelect={() => {
                if (!areBots) onChoose({ kind: "bot" });
              }}
            >
              <Bot aria-hidden className="text-muted-foreground" />
              {several ? "Bots of their own" : "A bot of its own"}
            </CommandItem>
          </CommandGroup>
        ) : null}
        {found.length > 0 ? (
          <CommandGroup heading={several ? "Workers of" : "A worker of"}>
            {found.map((each) => (
              <BotItem key={each.bot.id} {...each} onChoose={onChoose} />
            ))}
          </CommandGroup>
        ) : null}
        <CommandEmpty>No bots found.</CommandEmpty>
      </CommandList>
    </Command>
  );
}

interface BotToWorkFor {
  readonly bot: TaskChatRow;
  /** All the chats work for it now. */
  readonly isHere: boolean;
  /** One of the chats is on another computer. */
  readonly isElsewhere: boolean;
}

/** The person's bots that the chats can work for, or already do. */
function botsToWorkFor(
  state: OpenEpicState,
  chats: readonly OfferedChat[],
): readonly BotToWorkFor[] {
  if (!chats.some(({ offered }) => offered?.includes("agent"))) return [];
  const census = taskChatCensus(state);
  const worksFor = chats.map(({ chat }) =>
    chat.chatKind === "bot"
      ? null
      : owningBotId(state.chats.byId, chat.id, census),
  );
  return taskBotRows(state)
    .filter(
      (bot) =>
        bot.chatKind === "bot" &&
        bot.ownedByViewer &&
        !bot.pendingMove &&
        chats.every(
          ({ chat, offered }, index) =>
            chat.id !== bot.id &&
            (worksFor[index] === bot.id ||
              (offered?.includes("agent") ?? true)),
        ),
    )
    .map((bot) => ({
      bot,
      isHere: worksFor.every((id) => id === bot.id),
      isElsewhere: chats.some(({ chat }) => chat.hostId !== bot.hostId),
    }));
}

function BotItem(
  props: BotToWorkFor & { readonly onChoose: ListProps["onChoose"] },
): ReactNode {
  const { bot, isHere, isElsewhere } = props;
  return (
    <CommandItem
      value={`bot:${bot.id}`}
      data-checked={isHere}
      disabled={isElsewhere}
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
      {isElsewhere && bot.hostId !== null ? (
        <OtherComputer hostId={bot.hostId} />
      ) : null}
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
