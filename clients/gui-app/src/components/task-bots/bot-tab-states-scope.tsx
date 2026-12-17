import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { StoreApi } from "zustand/vanilla";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  BotTabStatesContext,
  botTabStates,
  createBotTabStatesStore,
  type BotTabStates,
} from "./bot-tab-state";
import { TaskChatIndicatorScope } from "./task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
} from "./task-panel/use-task-bots";

/**
 * Gives the tab strips of a task's desktop canvas the marks of the task's
 * bots and threads. One reader per canvas derives them from the bots'
 * summaries, under the indicators of the task's chats; a bot's or a thread's
 * tab selects its own mark, so a change re-renders only the tabs whose mark
 * changed.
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
