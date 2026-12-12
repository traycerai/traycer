import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  messageBotTargets,
  taskBotRows,
  taskChatMentionNode,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
import { messageBotWithMention } from "@/components/task-bots/message-bot-delivery";
import { botOfferable } from "@/components/task-bots/message-bot-reach";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Beside the notice of a chat that takes no person's message: "Message <bot>"
 * opens the bot the chat belongs to with the chat's chip at the end of its
 * message box, and the caret opens a menu of the task's other bots to do the
 * same in. Nothing where the person has no bot in the task to offer, or where
 * the task holds no record of the chat to mention. The bot's box that opens
 * decides whether it takes the chip; where it does not, the bar says so.
 */
export function MessageBotButton(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const { epicId, chatId } = props;
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const targets = useMessageBotTargets(handle, epicId, chatId, sessionHostId);
  // The bot whose box did not take the last press, said beside the button.
  const [refusedBot, setRefusedBot] = useState<string | null>(null);
  // A press still waiting for its bot's box; a new press or leaving ends it.
  const pendingRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      pendingRef.current?.();
    },
    [],
  );
  // The menu's pick, run once the menu is gone: while it is open the rest of
  // the page is hidden from focus, so the bot's message box could not take
  // the caret. Until the menu's own close has run, a pick also keeps that
  // close from handing focus back to the caret, whichever of the two comes
  // first (the menu's exit animation can hold its close back).
  const pickedRef = useRef<(() => void) | null>(null);
  const keepFocusOnCloseRef = useRef(false);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  const runPick = useCallback((): void => {
    const pick = pickedRef.current;
    if (pick === null) return;
    pickedRef.current = null;
    pick();
  }, []);
  // Stable, so it hears the menu leave the page and not each re-render.
  const onMenuContent = useCallback(
    (content: HTMLDivElement | null) => {
      // Gone from the page: a pick runs, also where the menu's own close is
      // skipped (its pane lost focus).
      if (content === null) window.setTimeout(runPick, 0);
    },
    [runPick],
  );
  if (handle === null || sessionHostId === null || targets === null) {
    return null;
  }
  const message = (bot: TaskChatRow, fromMenu: boolean): void => {
    pendingRef.current?.();
    pendingRef.current = null;
    setRefusedBot(null);
    const mention = taskChatMentionNode(
      handle.store.getState(),
      epicId,
      chatId,
    );
    if (mention === null) return;
    const name = displayTitle(bot.title, "bot");
    pendingRef.current = messageBotWithMention({
      taskId: epicId,
      botId: bot.id,
      sessionHostId,
      mention,
      onSettled: (outcome) => {
        pendingRef.current = null;
        if (outcome !== "refused") return;
        setRefusedBot(name);
        if (fromMenu) caretRef.current?.focus();
      },
    });
  };
  return (
    // On a phone the sentence keeps the bar's width and the button takes a
    // line of its own under it, at the right.
    <div className="flex shrink-0 flex-col items-end gap-1 max-md:basis-full">
      <ButtonGroup data-testid="message-bot-button">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="message-bot-primary"
          onClick={() => {
            message(targets.primary, false);
          }}
        >
          <BotMascot
            chatId={targets.primary.id}
            appearance={targets.primary.appearance ?? null}
            size="xs"
          />
          <span className="max-w-48 truncate">
            {messageLabel(targets.primary)}
          </span>
        </Button>
        {targets.others.length === 0 ? null : (
          <DropdownMenu
            onOpenChange={(open) => {
              if (!open) return;
              pickedRef.current = null;
              keepFocusOnCloseRef.current = false;
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                ref={caretRef}
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Message another bot"
                data-testid="message-bot-more"
              >
                <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-[min(90vw,16rem)]"
              data-testid="message-bot-menu"
              ref={onMenuContent}
              onCloseAutoFocus={(event) => {
                // A pick takes the caret to the bot's message box; Escape
                // and a click away return it to the caret.
                if (keepFocusOnCloseRef.current) event.preventDefault();
                keepFocusOnCloseRef.current = false;
                runPick();
              }}
            >
              <DropdownMenuLabel>Message another bot</DropdownMenuLabel>
              {targets.others.map((bot) => (
                <DropdownMenuItem
                  key={bot.id}
                  data-testid="message-bot-menu-item"
                  data-chat-id={bot.id}
                  onSelect={() => {
                    pickedRef.current = () => {
                      message(bot, true);
                    };
                    keepFocusOnCloseRef.current = true;
                  }}
                >
                  <BotMascot
                    chatId={bot.id}
                    appearance={bot.appearance ?? null}
                    size="xs"
                  />
                  <span className="min-w-0 truncate">
                    {displayTitle(bot.title, "bot")}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ButtonGroup>
      {refusedBot === null ? null : (
        <span role="status" data-testid="message-bot-refused">
          {refusedBot} can't take messages here right now.
        </span>
      )}
    </div>
  );
}

function messageLabel(bot: TaskChatRow): string {
  return `Message ${displayTitle(bot.title, "bot")}`;
}

/**
 * {@link messageBotTargets} for the open task, as it changes, over the bots
 * "Message <bot>" offers ({@link botOfferable}); `null` also while the task
 * holds no record of `chatId`, whose chip could not be built.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
): MessageBotTargets | null {
  const chats = useTaskSlice(handle, selectChats);
  const artifacts = useTaskSlice(handle, selectArtifacts);
  const deletedArtifacts = useTaskSlice(handle, selectDeletedArtifacts);
  const offerSource = useMemo(
    () =>
      handle === null || sessionHostId === null
        ? null
        : createBotOfferSource(handle, taskId, sessionHostId),
    [handle, sessionHostId, taskId],
  );
  const offered = useSyncExternalStore(
    offerSource === null ? subscribeNothing : offerSource.subscribe,
    offerSource === null ? readNothing : offerSource.read,
    offerSource === null ? readNothing : offerSource.read,
  );
  return useMemo(() => {
    if (chats === null || artifacts === null || deletedArtifacts === null) {
      return null;
    }
    if (chatRow(chats.byId, chatId) === null) return null;
    const ids = new Set(offered.length === 0 ? [] : offered.split("\n"));
    return messageBotTargets(
      { chats, artifacts, deletedArtifacts },
      chatId,
      (bot) => ids.has(bot.id),
    );
  }, [artifacts, chatId, chats, deletedArtifacts, offered]);
}

const selectChats = (state: OpenEpicState): OpenEpicState["chats"] =>
  state.chats;
const selectArtifacts = (state: OpenEpicState): OpenEpicState["artifacts"] =>
  state.artifacts;
const selectDeletedArtifacts = (
  state: OpenEpicState,
): OpenEpicState["deletedArtifacts"] => state.deletedArtifacts;

function subscribeNothing(): () => void {
  return () => undefined;
}

function readNothing(): string {
  return "";
}

/** One slice of the open task, re-rendering only when that slice changes. */
function useTaskSlice<T>(
  handle: OpenEpicStoreHandle | null,
  select: (state: OpenEpicState) => T,
): T | null {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const read = useCallback(
    (): T | null => (handle === null ? null : select(handle.store.getState())),
    [handle, select],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The ids of the task's bots "Message <bot>" offers, as one string, kept up
 * to date: read again only when something {@link botOfferable} reads has
 * changed - the task's bots or its chat-update result, a computer's
 * handshake, row or refusal of the task's store, or the tabs of the task's
 * header - and when a subscriber joins; answered from the last read
 * otherwise.
 */
function createBotOfferSource(
  handle: OpenEpicStoreHandle,
  taskId: string,
  sessionHostId: string,
): {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly read: () => string;
} {
  let version = 0;
  let cached: { readonly version: number; readonly value: string } | null =
    null;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const read = (): string => {
    if (cached !== null && cached.version === version) return cached.value;
    const value = taskBotRows(handle.store.getState())
      .filter((bot) => botOfferable(taskId, bot.id, sessionHostId))
      .map((bot) => bot.id)
      .join("\n");
    cached = { version, value };
    return value;
  };
  let unwatch: (() => void) | null = null;
  const subscribe = (onChange: () => void): (() => void) => {
    listeners.add(onChange);
    // What changed before this subscriber joined is not in the last read.
    version += 1;
    unwatch ??= watchBotOffers(handle, taskId, sessionHostId, changed);
    return () => {
      listeners.delete(onChange);
      if (listeners.size > 0) return;
      unwatch?.();
      unwatch = null;
    };
  };
  return { subscribe, read };
}

/**
 * Calls `onChange` on a change to anything {@link botOfferable} reads for the
 * task's bots: their rows as bots (not a worker's title), the task's
 * chat-update result, a computer's handshake, row or refusal of the task's
 * store, and the tabs of the task's header. The per-computer watches are
 * bound again only when the bots' computers change.
 */
function watchBotOffers(
  handle: OpenEpicStoreHandle,
  taskId: string,
  sessionHostId: string,
  onChange: () => void,
): () => void {
  let botsKey = "";
  let hostKey = "";
  let hostWatches: Array<() => void> = [];
  const readBots = (): boolean => {
    const bots = taskBotRows(handle.store.getState());
    const key = bots
      .map((bot) =>
        [
          bot.id,
          bot.hostId ?? "",
          bot.userId ?? "",
          bot.ownedByViewer ? "own" : "",
          bot.pendingMove ? "moving" : "",
        ].join("\u0000"),
      )
      .join("\n");
    if (key === botsKey) return false;
    botsKey = key;
    const hostIds = [
      ...new Set(bots.map((bot) => bot.hostId ?? sessionHostId)),
    ].sort();
    const nextHostKey = hostIds.join("\n");
    if (nextHostKey !== hostKey) {
      hostKey = nextHostKey;
      for (const unwatchHost of hostWatches) unwatchHost();
      hostWatches = hostIds.flatMap((hostId) => [
        subscribeHostOlderThanDataRefusal(hostId, taskId, onChange),
        subscribeHostRowChanged(hostId, onChange),
      ]);
    }
    return true;
  };
  readBots();
  const unwatchTask = handle.store.subscribe((now, before) => {
    const migrated = now.chatMigration !== before.chatMigration;
    const recordsChanged =
      now.chats !== before.chats ||
      now.artifacts !== before.artifacts ||
      now.deletedArtifacts !== before.deletedArtifacts;
    if (!migrated && !recordsChanged) return;
    const botsChanged = recordsChanged && readBots();
    if (migrated || botsChanged) onChange();
  });
  const unwatchManifests = subscribeNegotiatedManifests(onChange);
  let tiles = taskTiles(taskId);
  const unwatchTabs = useEpicCanvasStore.subscribe(() => {
    const next = taskTiles(taskId);
    if (next === tiles) return;
    tiles = next;
    onChange();
  });
  return () => {
    unwatchTask();
    unwatchManifests();
    unwatchTabs();
    for (const unwatchHost of hostWatches) unwatchHost();
  };
}

/** The tabs of the task's header, by identity: what a published-copy tab is read from. */
function taskTiles(taskId: string): object | null {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.resolveTabIdForEpic(taskId);
  if (tabId === null) return null;
  return canvasStore.canvasByTabId[tabId]?.tilesByInstanceId ?? null;
}
