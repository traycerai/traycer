import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import { ListSheet } from "@/components/chat-role-change/change-to";
import {
  chatToChoose,
  useChoosingAround,
} from "@/components/chat-choices/use-choosing";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import {
  botsToChoose,
  canTakeBack,
  choicesOf,
  placeOf,
  samePlace,
  type WaitingChats,
} from "@/lib/chat-choices/chat-places";
import { waitingName } from "@/lib/chat-choices/choice-words";
import { cn } from "@/lib/utils";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

/** With more bots than this the list has a search. */
const BOTS_WITHOUT_SEARCH = 8;
const FIND_A_BOT = "Find a bot";

/** While the list goes, its chats can be gone before it. */
const NONE: WaitingChats = new Map();

const HALVES = { agent: "A worker of", thread: "A thread of" } as const;
type Half = keyof typeof HALVES;

function halfOf(place: ChatChoicePlace | null): Half {
  return place?.kind === "thread" ? "thread" : "agent";
}

/** Of the entry with the tick: what is "selected" is only where Enter acts. */
const PLACE_IS_SPOKEN = "What it will be";

/** The start of the sentence that an entry of the list ends. */
export function ChangeThisTo(props: {
  readonly chat: ChatDuringMigration;
}): ReactNode {
  return (
    <span className="flex min-w-0 whitespace-pre">
      <span className="shrink-0">Change </span>
      <TruncatedTextWithTooltip
        text={waitingName(props.chat)}
        className="truncate"
      />
      <span className="shrink-0"> to</span>
    </span>
  );
}

/** The list of the chat that was tapped, on a phone. */
export function ChooseSheet(): ReactNode {
  const choosing = useChoosingAround();
  const chosenFor = chatToChoose(choosing, choosing.listOf);
  // It stays in the sheet while that goes.
  const [last, setLast] = useState(chosenFor);
  if (chosenFor !== null && chosenFor !== last) setLast(chosenFor);
  const chat = chosenFor ?? last;
  return (
    <ListSheet
      open={chosenFor !== null}
      onClose={() => {
        choosing.onListChange(null);
      }}
      title={chat === null ? null : <ChangeThisTo chat={chat} />}
    >
      {chat === null ? null : <ChooseList chat={chat} />}
    </ListSheet>
  );
}

/** All that a chat can become while the task migrates. */
export function ChooseList(props: {
  readonly chat: ChatDuringMigration;
}): ReactNode {
  const { chat } = props;
  const { chatId } = chat;
  const { task, onListChange, ...around } = useChoosingAround();
  const chats = around.chats ?? NONE;
  const order = useTaskBotOrder(useOpenEpicHandle().epicId);
  const choices = choicesOf(task.newest);
  const place = placeOf(chatId, chats, choices);
  const [half, setHalf] = useState(halfOf(place));
  // Another device can choose too: the open list goes to the half of its tick.
  const [lastPlace, setLastPlace] = useState(place);
  if (!samePlace(place, lastPlace)) {
    setLastPlace(place);
    setHalf(halfOf(place));
  }
  const [search, setSearch] = useState("");
  const bots = botsToChoose([chatId], chats, choices, order);
  const hasSearch = bots.length > BOTS_WITHOUT_SEARCH;
  const wanted = hasSearch ? search.trim().toLowerCase() : "";
  const found = bots.filter((bot) =>
    waitingName(bot).toLowerCase().includes(wanted),
  );
  const choose = (to: ChatChoicePlace): void => {
    if (samePlace(place, to)) onListChange(null);
    else around.choose(chatId, to);
  };
  const isBot = place?.kind === "bot";
  return (
    <>
      <Command
        variant="embedded"
        selection="flat"
        shouldFilter={false}
        label={FIND_A_BOT}
      >
        <CommandList label="Change to" className="max-h-none">
          <CommandGroup>
            <CommandItem
              value="own"
              data-checked={isBot}
              aria-description={isBot ? PLACE_IS_SPOKEN : undefined}
              // What Enter takes in a search is a bot that was found.
              disabled={wanted !== ""}
              onSelect={() => {
                choose({ kind: "bot" });
              }}
            >
              <Bot aria-hidden className="text-muted-foreground" />A bot of its
              own
            </CommandItem>
          </CommandGroup>
          {bots.length === 0 ? null : (
            <Tabs
              value={half}
              onValueChange={(value) => {
                setHalf(value === "thread" ? "thread" : "agent");
              }}
              className="gap-0"
            >
              <TabsList className="mx-1 w-auto" onKeyDown={leaveToList}>
                <TabsTrigger value="agent">
                  <WorkerMark className="size-3.5" />
                  {HALVES.agent}
                </TabsTrigger>
                <TabsTrigger value="thread">
                  <ThreadMark className="size-3.5" />
                  {HALVES.thread}
                </TabsTrigger>
              </TabsList>
              {hasSearch ? (
                <CommandInput
                  placeholder={FIND_A_BOT}
                  value={search}
                  onValueChange={setSearch}
                />
              ) : null}
              <TabsContent
                value={half}
                className={cn(
                  "flex-none overflow-y-auto",
                  // One height for all that is found, so that nothing moves.
                  hasSearch
                    ? "h-54 pointer-coarse:h-80"
                    : "max-h-54 pointer-coarse:max-h-80",
                )}
              >
                <CommandGroup aria-label={HALVES[half]}>
                  {found.map((bot) => (
                    <BotEntry
                      key={bot.chatId}
                      bot={bot}
                      isPlace={samePlace(place, {
                        kind: half,
                        botChatId: bot.chatId,
                      })}
                      onSelect={() => {
                        choose({ kind: half, botChatId: bot.chatId });
                      }}
                    />
                  ))}
                </CommandGroup>
                {found.length === 0 ? (
                  <p className="py-6 text-center">No bots found.</p>
                ) : null}
              </TabsContent>
            </Tabs>
          )}
        </CommandList>
      </Command>
      {chat.role === null ? (
        <NotKnownNote
          isChosen={choices.has(chatId)}
          onTakeBack={
            canTakeBack(chatId, chats, choices)
              ? () => {
                  around.choose(chatId, null);
                }
              : null
          }
        />
      ) : null}
    </>
  );
}

/** Of a chat whose role is not known, so no entry stands for its way back. */
function NotKnownNote(props: {
  readonly isChosen: boolean;
  /** `null` while another choice needs this one. */
  readonly onTakeBack: (() => void) | null;
}): ReactNode {
  return (
    <p className="border-t border-border/60 px-3 py-2 text-ui-xs text-muted-foreground">
      {props.isChosen
        ? "This is your choice."
        : "It is not known yet what this chat becomes. You can choose now."}{" "}
      {props.onTakeBack === null ? null : (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          onClick={props.onTakeBack}
        >
          Take it back
        </Button>
      )}
    </p>
  );
}

/**
 * The entry that is marked in the list is not what has the focus here, so Enter
 * must not take it. The arrows go on into the list.
 */
function leaveToList(event: KeyboardEvent<HTMLElement>): void {
  if (event.key === "Enter") event.stopPropagation();
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.currentTarget.closest<HTMLElement>("[cmdk-list]")?.focus();
}

function BotEntry(props: {
  readonly bot: ChatDuringMigration;
  /** The chat will be there. */
  readonly isPlace: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  const { bot, isPlace, onSelect } = props;
  return (
    <CommandItem
      value={`bot:${bot.chatId}`}
      data-checked={isPlace}
      aria-description={isPlace ? PLACE_IS_SPOKEN : undefined}
      onSelect={onSelect}
    >
      <BotMascot
        chatId={bot.chatId}
        appearance={null}
        taskId={null}
        size="xs"
      />
      <TruncatedTextWithTooltip
        text={waitingName(bot)}
        className="min-w-0 grow truncate"
      />
    </CommandItem>
  );
}
