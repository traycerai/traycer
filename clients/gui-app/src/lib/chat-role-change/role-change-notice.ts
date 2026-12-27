import { z } from "zod";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  roleChangeKey,
  type ChatChange,
  type DoneChange,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import { isRoleChangeWindowOpen } from "@/lib/chat-role-change/role-change-windows";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** How a change went, as the app says it where no window does. */
export interface RoleChangeNotice {
  readonly epicId: string;
  /** The task as it was open then: it can be closed while the notice stands. */
  readonly handle: OpenEpicStoreHandle;
  readonly chat: ChatProjection;
  /** Presses up to this one say nothing any more. */
  readonly order: number;
  /** The app refused before there was a press, so nothing is newer. */
  readonly isWithoutPress: boolean;
  readonly end:
    | { readonly kind: "done"; readonly done: DoneChange }
    | RefusedChange;
}

interface Changes {
  readonly changes: ReadonlyMap<string, ChatChange>;
  readonly headings: ReadonlyMap<string, { readonly done: DoneChange | null }>;
}

const ids = z.array(z.string());

function idsOf(key: string): readonly string[] {
  return ids.parse(JSON.parse(key));
}

/** The person's tasks in which a change has no end yet. */
export function tasksBeingChanged(
  { changes }: Pick<Changes, "changes">,
  personId: string,
): readonly string[] {
  const tasks = new Set<string>();
  for (const [key, change] of changes) {
    const [ofPerson, epicId] = idsOf(key);
    if (change.kind === "on-its-way" && ofPerson === personId)
      tasks.add(epicId);
  }
  return [...tasks];
}

/** What there is to say of the change that ended between two states. */
export function noticeOf(
  now: Changes,
  before: Changes,
  personId: string,
): RoleChangeNotice | null {
  for (const [key, change] of now.changes) {
    if (change.kind !== "refused") continue;
    const was = before.changes.get(key);
    // A refusal is put again, the same one, once the list has caught up.
    const isKnown = was?.kind === "refused" && was.refusal === change.refusal;
    const [ofPerson, epicId, chatId] = idsOf(key);
    if (isKnown || ofPerson !== personId) continue;
    const isWithoutPress = was?.kind !== "on-its-way";
    return withChat(epicId, chatId, {
      order: isWithoutPress ? lastPress(now) : was.order,
      isWithoutPress,
      end: change,
    });
  }
  for (const [key, { done }] of now.headings) {
    const [ofPerson, epicId] = idsOf(key);
    const isKnown = done === before.headings.get(key)?.done;
    if (done === null || isKnown || ofPerson !== personId) continue;
    return withChat(epicId, done.chatId, {
      order: done.order,
      isWithoutPress: false,
      end: { kind: "done", done },
    });
  }
  return null;
}

/** The last press that has no end yet. */
function lastPress({ changes }: Pick<Changes, "changes">): number {
  let last = 0;
  for (const change of changes.values())
    if (change.kind === "on-its-way") last = Math.max(last, change.order);
  return last;
}

/** `null` while a window says it, and for a chat that no open task has. */
function withChat(
  epicId: string,
  chatId: string,
  notice: Pick<RoleChangeNotice, "order" | "isWithoutPress" | "end">,
): RoleChangeNotice | null {
  if (isRoleChangeWindowOpen(epicId)) return null;
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const chat = chatRow(handle.store.getState().chats.byId, chatId);
  return chat === null ? null : { ...notice, epicId, handle, chat };
}

/**
 * The notice that stands when `came` was added. A press before the one that is
 * shown never takes its place, and a new press of the same chat ends it.
 */
export function noticeAfter(
  shown: RoleChangeNotice | null,
  came: RoleChangeNotice | null,
  { changes }: Pick<Changes, "changes">,
  personId: string,
): RoleChangeNotice | null {
  const isNewest =
    came !== null &&
    (shown === null || came.isWithoutPress || came.order > shown.order);
  const stands = isNewest ? came : shown;
  if (stands === null) return null;
  const { epicId, chat, order } = stands;
  const next = changes.get(roleChangeKey(personId, epicId, chat.id));
  return next?.kind === "on-its-way" && next.order > order ? null : stands;
}
