import { Fragment, use, useCallback, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { CourierExchange } from "@/components/courier/courier-bot-exchanges";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { chatRow } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { Button } from "@/components/ui/button";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { displayTitle } from "@/lib/display-title";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/** How many chats a line names before it counts the rest. */
const NAMED_PEERS = 3;

/**
 * Where a bot messaged other bots or threads, in its conversation: one quiet
 * centred line, as the day between messages is, naming each by its mark and
 * name, a bot by its mascot and a thread by the thread mark: "Messaged A",
 * "A and B", "A, B and C", "A, B and 2 others". It has no time and no
 * actions; a name opens that chat. The line never wraps: names shorten
 * instead, so on touch each name's taller hit area covers only that name.
 */
export function CourierBotExchangeLine(props: {
  readonly exchange: CourierExchange;
}): ReactNode {
  const { peers } = props.exchange;
  const named =
    peers.length > NAMED_PEERS ? peers.slice(0, NAMED_PEERS - 1) : peers;
  const others = peers.length - named.length;
  return (
    <div
      data-courier-exchange-line=""
      // On touch each name gets a finger-sized hit area, the line's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch the names' taller hit areas reach past the line into the
      // bubble drawn after it, so the line stands above that bubble there.
      className="flex w-full justify-center px-4 py-1.5 pointer-coarse:relative pointer-coarse:z-10"
    >
      <p className="m-0 flex max-w-full min-w-0 items-center justify-center gap-x-1 text-center text-ui-xs whitespace-nowrap text-muted-foreground">
        <span className="shrink-0">Messaged</span>
        {named.map((peer, index) => {
          const last = index === named.length - 1;
          // A comma after every name but the last two, and "and" before the
          // last; past three, a comma after each name before the count.
          const comma = others === 0 ? index < named.length - 2 : !last;
          return (
            <Fragment key={peer}>
              {index > 0 && last && others === 0 ? (
                <span className="shrink-0">and</span>
              ) : null}
              <span className="inline-flex min-w-0 items-center">
                <ExchangePeerName chatId={peer} />
                {comma ? <span className="shrink-0">,</span> : null}
              </span>
            </Fragment>
          );
        })}
        {others === 0 ? null : (
          <span className="shrink-0">and {others} others</span>
        )}
      </p>
    </div>
  );
}

/** A chat's mark and name, which opens it as a mention of it does. */
function ExchangePeerName(props: { readonly chatId: string }): ReactNode {
  const { chatId } = props;
  const taskId = useCourierChatScope()?.taskId ?? null;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const kind = useChatTitleKind(chatId);
  const record = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) => chatRow(state.chats.byId, chatId),
      [chatId],
    ),
    null,
  );
  const press = useClickNotDrag(() => {
    if (taskId !== null) openTaskChat(taskId, chatId, mobileTarget);
  });
  return (
    <Button
      type="button"
      variant="plain-link"
      size="inline-xs"
      {...press}
      className="max-w-48 min-w-0 shrink"
    >
      <TaskChatMark
        chat={{ chatId, ownerUserId: null, hostId: record?.hostId ?? null }}
        className="size-3.5"
        fallback={<Bot className="size-3.5" aria-hidden />}
        mascotSize={14}
      />
      <span className="min-w-0 truncate font-normal text-foreground/75">
        {displayTitle(
          record?.title ?? "",
          kind === "thread" ? "thread" : "bot",
        )}
      </span>
    </Button>
  );
}
