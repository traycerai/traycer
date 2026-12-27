import { useState } from "react";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { ChatRoleFact } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";

/**
 * Whether the task's list just made a worker of a chat whose own computer
 * still states a bot or a thread. Only the change itself tells: a list that
 * has a worker from before is as likely late with the news that it is a bot
 * now. Whichever of the two speaks next has the last word.
 */
export function useListSaysWorker(
  /** The kind its row states, `null` for none: a place in the list is no word. */
  listed: ChatKind | null,
  stated: ChatRoleFact["kind"],
): boolean {
  const [seen, setSeen] = useState({ listed, stated, saysWorker: false });
  if (seen.listed === listed && seen.stated === stated) return seen.saysWorker;
  const saysWorker =
    listed === "agent" &&
    (seen.listed === "bot" || seen.listed === "thread") &&
    (stated === "bot" || stated === "thread");
  setSeen({ listed, stated, saysWorker });
  return saysWorker;
}
