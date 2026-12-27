import { useCallback, useState, type ReactNode } from "react";
import {
  useChangeOnItsWay,
  useTakesLong,
} from "@/lib/chat-role-change/change-on-its-way";
import { BotChangeList } from "./bot-change-list";

/** What stands at a bot row's "…": the list its menu opened, or the dots. */
export type OverBotMenu = "list" | "change" | null;

export interface BotRowChange {
  readonly openList: () => void;
  readonly over: OverBotMenu;
  /** The list, `null` until it was opened once: nothing is read for it before. */
  readonly list: ReactNode;
}

/** "Change to…" of a bot's row, apart from the entry in its menu. */
export function useBotRowChange(
  epicId: string,
  botId: string,
  /** The row's "…" as it is now, `null` when the row has gone. */
  opener: () => HTMLElement | null,
): BotRowChange {
  const [list, setList] = useState<{
    readonly anchor: HTMLElement | null;
    readonly isOpen: boolean;
  } | null>(null);
  const close = useCallback(() => {
    setList((opened) => opened && { ...opened, isOpen: false });
  }, []);
  const change = useChangeOnItsWay(epicId, botId);
  // One that takes long gives the "…" back: the bot is managed meanwhile.
  const takesLong = useTakesLong(change?.sentAt ?? null);
  const listOver = list?.isOpen === true ? "list" : null;
  return {
    openList: () => {
      setList({ anchor: opener(), isOpen: true });
    },
    over: change !== null && !takesLong ? "change" : listOver,
    list: list && (
      <BotChangeList
        {...list}
        epicId={epicId}
        botId={botId}
        opener={opener}
        onClose={close}
      />
    ),
  };
}
