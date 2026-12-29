import { createContext, use, useMemo, useState } from "react";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  NOTHING_KNOWN,
  useTaskChoices,
  type TaskChoices,
} from "@/lib/chat-choices/chat-choices-store";
import type { WaitingChats } from "@/lib/chat-choices/chat-places";
import {
  CHOICES_METHOD,
  chooseChats,
  undoLastPress,
  type ChoicesWay,
} from "@/lib/chat-choices/choose-chats";
import {
  choosingMoment,
  type ChoosingMoment,
} from "@/lib/chat-choices/choosing-moment";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

/** What is chosen of the person's chats in the wait, and what can be. */
export interface Choosing {
  readonly moment: ChoosingMoment;
  /** Their computer has a list of choices to ask for. */
  readonly keepsChoices: boolean;
  /** `null` without a computer to ask, or when it keeps no choices. */
  readonly way: ChoicesWay | null;
  /** The chats as they are drawn, `null` while their roles do not count. */
  readonly chats: WaitingChats | null;
  readonly task: TaskChoices;
}

/**
 * `none` for a computer that does not name them. One that keeps no choices has
 * none, also when it had some before it came back on an older version.
 */
export function useChoosing(chats: WaitingChats | "none" | null): Choosing {
  const { epicId } = useOpenEpicHandle();
  const hostId = useEpicSessionHostId();
  const client = useEpicSessionHostClient();
  const keepsChoices = useHostSupportsMethod(hostId, CHOICES_METHOD);
  const known = useTaskChoices(epicId, hostId ?? "");
  const task = keepsChoices ? known : NOTHING_KNOWN;
  const way = useMemo(
    () =>
      client === null || hostId === null || !keepsChoices
        ? null
        : { epicId, hostId, client },
    [client, epicId, hostId, keepsChoices],
  );
  const moment = choosingMoment({
    keepsChoices,
    answer: task.newest,
    chats,
  });
  return {
    moment,
    keepsChoices,
    way,
    chats: chats === "none" ? null : chats,
    task,
  };
}

/** The chat while the person can choose what it becomes, else `null`. */
export function chatToChoose(
  { chats, moment }: Choosing,
  chatId: string | null,
): ChatDuringMigration | null {
  const chat = moment === "now" ? chats?.get(chatId ?? "") : undefined;
  return chat?.canChoose === true ? chat : null;
}

/** It in the window, with what a press does. */
export interface ChoosingInWindow extends Choosing {
  /** The chat whose list is open. It stays open when the chat moves. */
  readonly listOf: string | null;
  readonly onListChange: (chatId: string | null) => void;
  /** The chat whose row was just brought into sight. */
  readonly sought: BeforeNowState["sought"];
  /** `null` takes the choice back. */
  readonly choose: (chatId: string, place: ChatChoicePlace | null) => void;
  readonly undo: () => void;
}

export const ChoosingContext = createContext<ChoosingInWindow | null>(null);

/** Opens the list of a chat, and sends what is chosen in it. */
export function useChoosingInWindow(
  choosing: Choosing,
  sought: BeforeNowState["sought"],
): ChoosingInWindow {
  const { way, chats } = choosing;
  const [listOf, setListOf] = useState<string | null>(null);
  return {
    ...choosing,
    listOf,
    onListChange: setListOf,
    sought,
    choose: (chatId, place) => {
      setListOf(null);
      if (way !== null && chats !== null)
        void chooseChats(way, chats, [chatId], place);
    },
    undo: () => {
      if (way !== null && chats !== null) void undoLastPress(way, chats);
    },
  };
}

export function useChoosingAround(): ChoosingInWindow {
  const choosing = use(ChoosingContext);
  if (choosing === null) throw new Error("There is no wait around");
  return choosing;
}
