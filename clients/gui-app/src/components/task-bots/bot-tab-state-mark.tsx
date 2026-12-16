import { use, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { StoreApi } from "zustand/vanilla";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useEpicNodeIconTone } from "@/components/epic-canvas/use-epic-node-icon-tone";
import {
  APPROVAL_TONE,
  FAILURE_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  BotTabStatesContext,
  botTabStates,
  createBotTabStatesStore,
  sameBotTabState,
  type BotTabMark,
  type BotTabState,
  type BotTabStates,
} from "./bot-tab-state";
import { TaskChatIndicatorScope } from "./task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
} from "./task-panel/use-task-bots";

/**
 * Gives the tab strips of a task's desktop canvas the marks of the task's
 * bots. One reader per canvas derives them from the bots' summaries, under
 * the indicators of the task's chats; a bot's tab selects its own mark, so
 * a change re-renders only the tabs whose mark changed.
 */
export function BotTabStatesScope(props: {
  readonly epicId: string;
  readonly children: ReactNode;
}): ReactNode {
  const open = useMaybeOpenEpicHandle() !== null;
  const [store] = useState(createBotTabStatesStore);
  return (
    <BotTabStatesContext value={open ? store : null}>
      {open ? <BotTabStatesReader epicId={props.epicId} store={store} /> : null}
      {props.children}
    </BotTabStatesContext>
  );
}

function BotTabStatesReader(props: {
  readonly epicId: string;
  readonly store: StoreApi<BotTabStates>;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <BotTabStatesWriter epicId={props.epicId} store={props.store} />
    </TaskChatIndicatorScope>
  );
}

function BotTabStatesWriter(props: {
  readonly epicId: string;
  readonly store: StoreApi<BotTabStates>;
}): null {
  const { store } = props;
  const bots = useOpenTaskBotSummaries(props.epicId);
  const states = useMemo(() => botTabStates(bots), [bots]);
  // Before paint, so a tab's mark changes in the frame its row's does.
  useLayoutEffect(() => {
    store.setState(states, true);
  }, [store, states]);
  return null;
}

const MARK_LABEL: Readonly<Record<BotTabMark, string>> = {
  failed: "Failed",
  reply: "Needs you",
  approval: "Needs you",
  working: "Working",
};

/** The tone each mark but Working draws, as a chat's tab drew it before. */
const MARK_TONE: Readonly<
  Record<Exclude<BotTabMark, "working">, IndicatorTone>
> = {
  failed: FAILURE_TONE,
  reply: INTERVIEW_TONE,
  approval: APPROVAL_TONE,
};

/**
 * A bot's mascot in a canvas tab, in a fixed 16px box whose lower-right
 * corner wears the bot's mark, so the tab keeps its width with or without
 * one. Outside a desktop canvas the box holds the mascot alone.
 */
export function BotTabMascot(props: {
  readonly chatId: string;
  /** The host the tab is bound to. */
  readonly tabHostId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const store = use(BotTabStatesContext);
  return (
    <span
      data-testid="bot-tab-mascot"
      className="relative inline-flex size-4 shrink-0"
    >
      {props.children}
      {store === null ? null : (
        <BotTabStateSlot
          store={store}
          chatId={props.chatId}
          tabHostId={props.tabHostId}
        />
      )}
    </span>
  );
}

function BotTabStateSlot(props: {
  readonly store: StoreApi<BotTabStates>;
  readonly chatId: string;
  readonly tabHostId: string | null;
}): ReactNode {
  const { chatId } = props;
  const state = useStoreWithEqualityFn(
    props.store,
    (states): BotTabState | null => states.get(chatId) ?? null,
    sameBotTabState,
  );
  if (state === null) return null;
  return (
    <BotTabStateCorner
      chatId={chatId}
      state={state}
      tabHostId={props.tabHostId}
    />
  );
}

/**
 * The mark, unless the bot's row says why it is read-only or set aside in its
 * place, or the tab shows the chat's copy while the host it is bound to is out
 * of reach.
 */
function BotTabStateCorner(props: {
  readonly chatId: string;
  readonly state: BotTabState;
  readonly tabHostId: string | null;
}): ReactNode {
  const { state } = props;
  const powers = useChatRowPowers(props.chatId, state.hostId);
  const reachability = useHostReachability(
    props.tabHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  if (powers !== "full" || reachability.status === "unreachable") return null;
  return (
    <span
      data-testid="bot-tab-state-mark"
      data-mark={state.mark}
      // A disc of the tab's own ground, resting, hovered or in front, so the
      // mark reads as cut out of the mascot. The ground is the strip's
      // canvas under the tab's foreground tint.
      className="absolute -right-1 -bottom-1 flex size-3 items-center justify-center rounded-full bg-canvas"
    >
      <span
        aria-hidden
        className="absolute inset-0 rounded-full transition-[background-color] duration-300 ease-spring group-data-[active=true]:bg-foreground/8 group-data-[active=false]:group-hover:bg-foreground/5"
      />
      {state.mark === "working" ? (
        <WorkingGlyph />
      ) : (
        <StatusGlyph
          status={MARK_TONE[state.mark]}
          className="relative size-2.5"
          testId={undefined}
          label={MARK_LABEL[state.mark]}
        />
      )}
    </span>
  );
}

/** The running dots in a chat's tint, as a working chat's tab drew them. */
function WorkingGlyph(): ReactNode {
  const tone = useEpicNodeIconTone("chat");
  return (
    <span
      className={cn(
        "relative flex items-center justify-center",
        tone.className,
      )}
      style={tone.style}
    >
      <StatusGlyph
        status="running"
        // The dots keep their own 14px box; drawn at 10px as a whole.
        className="size-3.5 scale-[calc(10/14)]"
        testId={undefined}
        label={MARK_LABEL.working}
      />
    </span>
  );
}
