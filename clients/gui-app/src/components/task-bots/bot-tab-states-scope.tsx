import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { StoreApi } from "zustand/vanilla";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  BotTabStatesContext,
  ThreadTabStatesContext,
  botTabStates,
  createBotTabStatesStore,
  createThreadTabStatesStore,
  threadTabStates,
  type BotTabStates,
  type ThreadTabStates,
} from "./bot-tab-state";
import { TaskChatIndicatorScope } from "./task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
} from "./task-panel/use-task-bots";

/**
 * Gives the tab strips of a task's desktop canvas the marks of the task's
 * bots and the rolled-up states of its threads. One reader per canvas derives
 * both from the bots' summaries, under the indicators of the task's chats;
 * each tab selects only its own entry, so a change re-renders only the tabs
 * whose state changed.
 */
export function BotTabStatesScope(props: {
  readonly epicId: string;
  readonly children: ReactNode;
}): ReactNode {
  const open = useMaybeOpenEpicHandle() !== null;
  const [store] = useState(createBotTabStatesStore);
  const [threadStore] = useState(createThreadTabStatesStore);
  return (
    <BotTabStatesContext value={open ? store : null}>
      <ThreadTabStatesContext value={open ? threadStore : null}>
        {open ? (
          <ChatsAheadScope>
            <BotTabStatesReader
              epicId={props.epicId}
              store={store}
              threadStore={threadStore}
            />
          </ChatsAheadScope>
        ) : null}
        {props.children}
      </ThreadTabStatesContext>
    </BotTabStatesContext>
  );
}

function BotTabStatesReader(props: {
  readonly epicId: string;
  readonly store: StoreApi<BotTabStates>;
  readonly threadStore: StoreApi<ThreadTabStates>;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <BotTabStatesWriter
        epicId={props.epicId}
        store={props.store}
        threadStore={props.threadStore}
      />
    </TaskChatIndicatorScope>
  );
}

function BotTabStatesWriter(props: {
  readonly epicId: string;
  readonly store: StoreApi<BotTabStates>;
  readonly threadStore: StoreApi<ThreadTabStates>;
}): null {
  const { store, threadStore } = props;
  const bots = useOpenTaskBotSummaries(props.epicId);
  const states = useMemo(() => botTabStates(bots), [bots]);
  const threadStates = useMemo(() => threadTabStates(bots), [bots]);
  // Before paint, so a tab's mark changes in the frame its row's does.
  useLayoutEffect(() => {
    store.setState(states, true);
    threadStore.setState(threadStates, true);
  }, [store, states, threadStore, threadStates]);
  return null;
}
