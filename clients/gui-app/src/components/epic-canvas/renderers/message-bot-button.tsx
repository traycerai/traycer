import {
  useCallback,
  useMemo,
  useRef,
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
import {
  botTakesMessageNow,
  heldBotSessions,
} from "@/components/task-bots/message-bot-reach";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { openBotWithMention } from "@/components/task-bots/task-panel/task-panel-open";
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
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Beside the notice of a chat that takes no person's message: "Message <bot>"
 * opens the bot the chat belongs to with the chat's chip at the end of its
 * message box, and the caret opens a menu of the task's other bots to do the
 * same in. Nothing where the person has no bot in the task whose message box
 * would take it, or where the task holds no record of the chat to mention.
 */
export function MessageBotButton(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const { epicId, chatId } = props;
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const { targets, recheck } = useMessageBotTargets(
    handle,
    epicId,
    chatId,
    sessionHostId,
  );
  // The menu's pick, run once the menu is gone: while it is open the rest of
  // the page is hidden from focus, so the bot's message box could not take
  // the caret. Until the menu's own close has run, a pick also keeps that
  // close from handing focus back to the caret, whichever of the two comes
  // first (the menu's exit animation can hold its close back).
  const pickedRef = useRef<(() => boolean) | null>(null);
  const keepFocusOnCloseRef = useRef(false);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  const runPick = useCallback((): void => {
    const pick = pickedRef.current;
    if (pick === null) return;
    pickedRef.current = null;
    if (!pick()) caretRef.current?.focus();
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
  const message = (botId: string): boolean => {
    const mention = taskChatMentionNode(
      handle.store.getState(),
      epicId,
      chatId,
    );
    const opened =
      mention !== null &&
      openBotWithMention(epicId, botId, sessionHostId, mention);
    // A bot that refused is read again, and the default chosen again.
    if (!opened) recheck();
    return opened;
  };
  return (
    // On a phone the sentence keeps the bar's width and the button takes a
    // line of its own under it, at the right.
    <div className="flex shrink-0 justify-end max-md:basis-full">
      <ButtonGroup data-testid="message-bot-button">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="message-bot-primary"
          onClick={() => {
            message(targets.primary.id);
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
                    // Read again when it runs: the bot as it is then.
                    pickedRef.current = () => message(bot.id);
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
    </div>
  );
}

function messageLabel(bot: TaskChatRow): string {
  return `Message ${displayTitle(bot.title, "bot")}`;
}

/**
 * {@link messageBotTargets} for the open task, as it changes, over the bots
 * whose message box takes a message now ({@link botTakesMessageNow}); `null`
 * also while the task holds no record of `chatId`, whose chip could not be
 * built.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
): {
  readonly targets: MessageBotTargets | null;
  readonly recheck: () => void;
} {
  const chats = useTaskSlice(handle, selectChats);
  const artifacts = useTaskSlice(handle, selectArtifacts);
  const deletedArtifacts = useTaskSlice(handle, selectDeletedArtifacts);
  const reachSource = useMemo(
    () =>
      handle === null || sessionHostId === null
        ? null
        : createBotReachSource(handle, taskId, sessionHostId),
    [handle, sessionHostId, taskId],
  );
  const reach = useSyncExternalStore(
    reachSource === null ? subscribeNothing : reachSource.subscribe,
    reachSource === null ? readNoReach : reachSource.read,
    reachSource === null ? readNoReach : reachSource.read,
  );
  const targets = useMemo(() => {
    if (chats === null || artifacts === null || deletedArtifacts === null) {
      return null;
    }
    if (chatRow(chats.byId, chatId) === null) return null;
    const writable = new Set(reach.length === 0 ? [] : reach.split("\n"));
    return messageBotTargets(
      { chats, artifacts, deletedArtifacts },
      chatId,
      (bot) => writable.has(bot.id),
    );
  }, [artifacts, chatId, chats, deletedArtifacts, reach]);
  const recheck = useCallback(() => {
    reachSource?.recheck();
  }, [reachSource]);
  return { targets, recheck };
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

function readNoReach(): string {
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
 * The ids of the task's bots whose message box takes a message now, as one
 * string, kept up to date: read again only when something
 * {@link botTakesMessageNow} reads has changed - the task's bots, a
 * computer's handshake, version or refusal of the task's store, the task's
 * tabs, the sessions held of its bots or what one of those says of a
 * person's write - when a subscriber joins, and on {@link recheck}; answered
 * from the last read otherwise.
 */
function createBotReachSource(
  handle: OpenEpicStoreHandle,
  taskId: string,
  sessionHostId: string,
): {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly read: () => string;
  readonly recheck: () => void;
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
      .filter((bot) => botTakesMessageNow(taskId, bot.id, sessionHostId))
      .map((bot) => bot.id)
      .join("\n");
    cached = { version, value };
    return value;
  };
  let unwatch: (() => void) | null = null;
  const subscribe = (onChange: () => void): (() => void) => {
    listeners.add(onChange);
    // What changed before this subscriber joined (a sibling's session taken
    // in its mount) is not in the last read.
    version += 1;
    unwatch ??= watchBotReach(handle, taskId, sessionHostId, changed);
    return () => {
      listeners.delete(onChange);
      if (listeners.size > 0) return;
      unwatch?.();
      unwatch = null;
    };
  };
  return { subscribe, read, recheck: changed };
}

/**
 * Calls `onChange` on a change to anything {@link botTakesMessageNow} reads
 * for the task's bots: their rows as bots (not a worker's title), the task's
 * chat-update result, a computer's handshake, row or refusal of the task's
 * store, the task's tabs, and the sessions of its bots something holds, with
 * what each says of a person's write. The per-computer and per-session
 * watches are bound again only when those computers or sessions change.
 */
function watchBotReach(
  handle: OpenEpicStoreHandle,
  taskId: string,
  sessionHostId: string,
  onChange: () => void,
): () => void {
  let bots: ReadonlyArray<TaskChatRow> = [];
  let botsKey = "";
  let hostKey = "";
  let hostWatches: Array<() => void> = [];
  let sessions: ReadonlyArray<ChatSessionStoreHandle> = [];
  let sessionWatches: Array<() => void> = [];
  const readBots = (): boolean => {
    const next = taskBotRows(handle.store.getState());
    const key = next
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
    bots = next;
    botsKey = key;
    return true;
  };
  const bindHosts = (): void => {
    const hostIds = [
      ...new Set(bots.map((bot) => bot.hostId ?? sessionHostId)),
    ].sort();
    const key = hostIds.join("\n");
    if (key === hostKey) return;
    hostKey = key;
    for (const unwatch of hostWatches) unwatch();
    hostWatches = hostIds.flatMap((hostId) => [
      subscribeHostOlderThanDataRefusal(hostId, taskId, onChange),
      subscribeHostRowChanged(hostId, onChange),
    ]);
  };
  const bindSessions = (): boolean => {
    const next = heldBotSessions(taskId, bots, sessionHostId);
    if (
      next.length === sessions.length &&
      next.every((session, index) => session === sessions[index])
    ) {
      return false;
    }
    sessions = next;
    for (const unwatch of sessionWatches) unwatch();
    sessionWatches = next.map((session) =>
      session.store.subscribe((now, before) => {
        if (
          now.personWrite !== before.personWrite ||
          now.access?.canAct !== before.access?.canAct
        ) {
          onChange();
        }
      }),
    );
    return true;
  };
  readBots();
  bindHosts();
  bindSessions();
  const unwatchTask = handle.store.subscribe((now, before) => {
    const migrated = now.chatMigration !== before.chatMigration;
    const recordsChanged =
      now.chats !== before.chats ||
      now.artifacts !== before.artifacts ||
      now.deletedArtifacts !== before.deletedArtifacts;
    if (!migrated && !recordsChanged) return;
    const botsChanged = recordsChanged && readBots();
    if (botsChanged) {
      bindHosts();
      bindSessions();
    }
    if (migrated || botsChanged) onChange();
  });
  const unwatchSessions = getChatSessionRegistry().subscribe(() => {
    if (bindSessions()) onChange();
  });
  const unwatchManifests = subscribeNegotiatedManifests(onChange);
  const unwatchTabs = useEpicCanvasStore.subscribe((now, before) => {
    if (
      now.canvasByTabId !== before.canvasByTabId ||
      now.tabsById !== before.tabsById
    ) {
      onChange();
    }
  });
  return () => {
    unwatchTask();
    unwatchSessions();
    unwatchManifests();
    unwatchTabs();
    for (const unwatch of hostWatches) unwatch();
    for (const unwatch of sessionWatches) unwatch();
  };
}
