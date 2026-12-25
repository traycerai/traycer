import type { Chat, Task } from "../../client";
import { panels, type Panel } from "../navigation";
import type { ChatFocus } from "./navigator";

/** What the first screen of the stack shows. */
export type Place =
  | { readonly kind: "home" }
  /** A task whose chat is still being looked up. */
  | {
      readonly kind: "opening";
      readonly task: Task;
      readonly chatId: string | null;
      readonly focus: ChatFocus | null;
    }
  | {
      readonly kind: "chat";
      readonly task: Task;
      readonly chat: Chat;
      readonly focus: ChatFocus | null;
    }
  /** A task with no chat to show. */
  | { readonly kind: "panel"; readonly task: Task; readonly panel: Panel };

/** A task open on this phone. */
export interface Tab {
  readonly task: Task;
  /** The chats opened here, newest first. */
  readonly chats: readonly Chat[];
}

export interface Frame {
  readonly place: Place;
  /** The most recently used last. */
  readonly tabs: readonly Tab[];
}

/** What a newer read says about a chat. */
export type ChatPatch = Partial<Chat> & Pick<Chat, "id">;

const HOME: Place = { kind: "home" };
export const EMPTY_FRAME: Frame = { place: HOME, tabs: [] };
const MOST_TABS = 20;
const MOST_CHATS = 8;

export type FrameAction =
  | { type: "home" }
  | {
      type: "open";
      task: Task;
      chatId: string | null;
      focus: ChatFocus | null;
    }
  | { type: "chat"; task: Task; chat: Chat; focus: ChatFocus | null }
  | { type: "panel"; task: Task; panel: Panel }
  | { type: "close"; taskId: string }
  /** The server says these tasks were deleted or taken away. */
  | { type: "gone"; taskIds: ReadonlySet<string> }
  /** The person lost these computers, so the chats on them close. */
  | {
      type: "left";
      hostIds: ReadonlySet<string>;
      /** Where a chat without a computer of its own is. */
      servingHostId: string | null;
    }
  /** Newer copies of tasks and chats already shown. */
  | { type: "refresh"; tasks: readonly Task[]; chats: readonly ChatPatch[] }
  /** The chat screen has landed where it was asked to. */
  | { type: "landed" };

export function reduceFrame(frame: Frame, action: FrameAction): Frame {
  switch (action.type) {
    case "home":
      return frame.place.kind === "home" ? frame : { ...frame, place: HOME };
    case "open": {
      const { task, chatId, focus } = action;
      const tab = frame.tabs.find((item) => item.task.id === task.id);
      const chat = chatId
        ? tab?.chats.find((item) => item.id === chatId)
        : tab?.chats[0];
      return chat
        ? show(frame, { kind: "chat", task, chat, focus })
        : show(frame, { kind: "opening", task, chatId, focus });
    }
    case "chat":
      return show(frame, {
        kind: "chat",
        task: action.task,
        chat: action.chat,
        focus: action.focus,
      });
    case "panel":
      return show(frame, {
        kind: "panel",
        task: action.task,
        panel: action.panel,
      });
    case "close":
      return without(frame, new Set([action.taskId]));
    case "gone":
      return without(frame, action.taskIds);
    case "left":
      return withoutChatsOn(frame, action.hostIds, action.servingHostId);
    case "refresh":
      return refresh(frame, action.tasks, action.chats);
    case "landed":
      return frame.place.kind === "chat" && frame.place.focus
        ? { ...frame, place: { ...frame.place, focus: null } }
        : frame;
  }
}

type TaskPlace = Exclude<Place, { kind: "home" }>;
function show(frame: Frame, place: TaskPlace): Frame {
  const held = frame.tabs.find((tab) => tab.task.id === place.task.id);
  const task = held ? { ...held.task, ...place.task } : place.task;
  const chats = held?.chats ?? [];
  const tab: Tab = {
    task,
    chats:
      place.kind === "chat"
        ? [
            place.chat,
            ...chats.filter((chat) => chat.id !== place.chat.id),
          ].slice(0, MOST_CHATS)
        : chats,
  };
  return {
    place: { ...place, task },
    tabs: [...frame.tabs.filter((item) => item !== held), tab].slice(
      -MOST_TABS,
    ),
  };
}

// Closing what is on screen goes back to the task used before it.
function without(frame: Frame, ids: ReadonlySet<string>): Frame {
  const tabs = frame.tabs.filter((tab) => !ids.has(tab.task.id));
  if (tabs.length === frame.tabs.length) return frame;
  if (frame.place.kind === "home" || !ids.has(frame.place.task.id))
    return { ...frame, tabs };
  const next = tabs.at(-1);
  if (!next) return { place: HOME, tabs };
  return reduceFrame(
    { place: HOME, tabs },
    { type: "open", task: next.task, chatId: null, focus: null },
  );
}

function withoutChatsOn(
  frame: Frame,
  hostIds: ReadonlySet<string>,
  servingHostId: string | null,
): Frame {
  const lost = (chat: Chat) => {
    const hostId = chat.remoteHostId ?? servingHostId;
    return hostId !== null && hostIds.has(hostId);
  };
  if (!frame.tabs.some((tab) => tab.chats.some(lost))) return frame;
  const tabs = frame.tabs.map((tab) =>
    tab.chats.some(lost)
      ? { ...tab, chats: tab.chats.filter((chat) => !lost(chat)) }
      : tab,
  );
  const { place } = frame;
  if (place.kind !== "chat" || !lost(place.chat)) return { ...frame, tabs };
  return reduceFrame(
    { place: HOME, tabs },
    { type: "open", task: place.task, chatId: null, focus: null },
  );
}

function refresh(
  frame: Frame,
  tasks: readonly Task[],
  chats: readonly ChatPatch[],
): Frame {
  const newer = <Item extends { id: string }>(
    held: Item,
    rows: readonly (Partial<Item> & { id: string })[],
  ): Item => {
    const row = rows.find((item) => item.id === held.id);
    return row && differs(held, row) ? { ...held, ...row } : held;
  };
  let changed = false;
  const tabs = frame.tabs.map((tab) => {
    const task = newer(tab.task, tasks);
    const opened = tab.chats.map((chat) => newer(chat, chats));
    if (
      task === tab.task &&
      opened.every((chat, index) => chat === tab.chats[index])
    )
      return tab;
    changed = true;
    return { task, chats: opened };
  });
  if (!changed) return frame;
  const { place } = frame;
  if (place.kind === "home") return { ...frame, tabs };
  const task = newer(place.task, tasks);
  return {
    place:
      place.kind === "chat"
        ? { ...place, task, chat: newer(place.chat, chats) }
        : { ...place, task },
    tabs,
  };
}
function differs<Item extends object>(held: Item, next: Item) {
  return Object.entries(next).some(
    ([key, value]) =>
      !Object.is(
        Object.entries(held).find(([name]) => name === key)?.[1],
        value,
      ),
  );
}

/** What is kept on the phone between launches, for one account. */
export interface SavedFrame {
  readonly hostId: string | null;
  readonly frame: Frame;
}

export function writeFrame({ hostId, frame }: SavedFrame): string {
  const { place } = frame;
  return JSON.stringify({
    hostId,
    // Which tab is on screen, and its panel when it shows no chat.
    active: place.kind === "home" ? null : place.task.id,
    panel: place.kind === "panel" ? place.panel : null,
    tabs: frame.tabs.map(({ task, chats }) => ({
      id: task.id,
      title: task.title,
      kind: task.kind,
      chats: chats.map((chat) => ({
        id: chat.id,
        title: chat.title,
        kind: chat.kind,
        parentId: chat.parentId,
        threadOf: chat.threadOf,
        remoteHostId: chat.remoteHostId,
        appearance: chat.appearance,
      })),
    })),
  });
}

export function readFrame(raw: string | null): SavedFrame | null {
  if (!raw) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(saved) || !Array.isArray(saved.tabs)) return null;
  const tabs = saved.tabs.flatMap((tab: unknown): Tab[] => {
    if (!isRecord(tab)) return [];
    const { id, title, kind, chats } = tab;
    if (typeof id !== "string" || typeof title !== "string") return [];
    return [
      {
        task: {
          id,
          title,
          ...(kind === "task" || kind === "factory" ? { kind } : {}),
        },
        chats: Array.isArray(chats) ? chats.filter(isChat) : [],
      },
    ];
  });
  const hostId = typeof saved.hostId === "string" ? saved.hostId : null;
  const frame = { place: HOME, tabs };
  const active = tabs.find((tab) => tab.task.id === saved.active);
  if (!active) return { hostId, frame };
  const { task } = active;
  return {
    hostId,
    frame: reduceFrame(
      frame,
      isPanel(saved.panel)
        ? { type: "panel", task, panel: saved.panel }
        : { type: "open", task, chatId: null, focus: null },
    ),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isPanel(value: unknown): value is Panel {
  return typeof value === "string" && Object.hasOwn(panels, value);
}
function isChat(value: unknown): value is Chat {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string"
  );
}
