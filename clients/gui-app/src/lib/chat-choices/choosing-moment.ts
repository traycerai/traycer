import type { ChatChoicesResponse } from "@traycer/protocol/host/epic/chat-choices";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import {
  chatsToChoose,
  type WaitingChats,
} from "@/lib/chat-choices/chat-places";

/** What the person can do about their chats while the task migrates. */
export type ChoosingMoment =
  /** Their computer keeps no choices, or does not name the chats. */
  | "when-done"
  /** No chat can become anything else. */
  | "nothing"
  | "in-a-moment"
  | "now";

/** The first of them that fits. */
export function choosingMoment(now: {
  readonly keepsChoices: boolean;
  readonly answer: ChatChoicesResponse | null;
  /** `null` until the computer has named them with their roles. */
  readonly chats: WaitingChats | "none" | null;
  readonly personRole: PermissionRole | null;
}): ChoosingMoment {
  const { keepsChoices, answer, chats, personRole } = now;
  if (!keepsChoices || answer?.kind === "none" || chats === "none")
    return "when-done";
  if (chats === null) return "in-a-moment";
  if (!canBecomeAnother(chats)) return "nothing";
  const isRoleKnown = [...chats.values()].some(({ role }) => role !== null);
  return isRoleKnown && chatsToChoose(chats, answer, personRole).length > 0
    ? "now"
    : "in-a-moment";
}

/** The only bot has no other one to go to. */
function canBecomeAnother(chats: WaitingChats): boolean {
  const all = [...chats.values()];
  const bots = all.filter(
    (chat) => !chat.archived && chat.role?.kind === "bot",
  );
  return all.some(
    ({ canChoose, role }) =>
      canChoose && (role?.kind !== "bot" || bots.length > 1),
  );
}
