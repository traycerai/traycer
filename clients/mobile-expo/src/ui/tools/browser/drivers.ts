import { browserTabDriverNames } from "@/components/epic-canvas/sidebar/browser-driver-coalescing";
import { useCoalescedBrowserTabDrivers } from "@/components/epic-canvas/sidebar/use-coalesced-browser-tab-drivers";
import type { BrowserTabDriver } from "@traycer/protocol/host/browser/contracts";
import { useMemo } from "react";
import type { ComputerClient } from "../../../client";
import { openTask } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";

export type ChatTitles = ReadonlyMap<
  string,
  { readonly id: string; readonly title: string }
>;

/** The task's chats by id, for naming who uses a page. */
export function useChatTitles(
  computer: ComputerClient,
  taskId: string,
): ChatTitles {
  const { rows } = useReadable(openTask(computer, taskId));
  return useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
}

export interface TabDriver {
  readonly chat: { readonly id: string; readonly title: string };
  readonly label: string;
}

/** The agent using a page now. It holds still while an agent acts in bursts. */
export function useTabDriver(
  drivenBy: readonly BrowserTabDriver[],
  chats: ChatTitles,
): TabDriver | null {
  const drivers = useCoalescedBrowserTabDrivers(drivenBy);
  const chat = drivers.length === 0 ? undefined : chats.get(drivers[0].chatId);
  if (chat === undefined) return null;
  return {
    chat,
    label: `Open driving agent: ${browserTabDriverNames(drivers, chats).join(", ")}`,
  };
}
