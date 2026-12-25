import { createContext, use, type ReactNode } from "react";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { Chat, ComputerClient, Task } from "../../client";
import type { Panel } from "../navigation";
import type { Section } from "../settings/sections";

/**
 * How a screen gets anywhere. `useNavigator()` works in every component of the
 * signed-in app, including inside sheets.
 *
 * Two kinds of move:
 * - Places (`home`, `openTask`, `openChat`, …) change what the app is showing.
 *   They close every sheet and pushed screen first.
 * - `push` and `present` add a screen of the caller's own. `push` slides in on
 *   the nearest stack: inside a sheet it stays in that sheet.
 */
export interface Navigator {
  /** The new-task composer with the draft the person left in it. */
  home(): void;
  /** A new, separate draft. `text` fills it. */
  newTask(text: string | null): void;
  newFactory(): void;
  /** The view this phone last had of the task, or its first bot. */
  openTask(task: TaskRef): void;
  openChat(task: TaskRef, chat: ChatRef, focus: ChatFocus | null): void;
  /** A chat known only by id, as from a notification or a link. */
  openChatId(task: TaskRef, chatId: string, focus: ChatFocus | null): void;
  /** The task's bottom sheet, on this tab. */
  openPanel(task: TaskRef, panel: Panel): void;
  /** The same tab as a whole screen. */
  openPanelScreen(task: TaskRef, panel: Panel): void;
  newChat(task: Task, kind: "bot" | "worker"): void;
  /** A bot's settings, or the rename form of a worker or thread. */
  editChat(task: Task, chat: Chat): void;
  /** Takes the task off this phone's open list. The task is not changed. */
  closeTask(taskId: string): void;

  openDrawer(): void;
  /** What is happening in every task. `home` is the composer. */
  openHomePage(): void;
  openHistory(): void;
  openNotifications(): void;
  openSearch(): void;
  openSettings(section: Section | null): void;
  /** Lets the person pick the computer the app works through. */
  switchComputer(): void;
  signOut(): void;

  push(screen: Screen): void;
  /**
   * Closes every sheet, then pushes on the app's own stack. For a screen that
   * takes vertical drags, which a sheet would read as closing it.
   */
  pushRoot(screen: Screen): void;
  present(sheet: SheetScreen): void;
  /** One step back. At the first screen of a sheet it closes the sheet. */
  back(): void;
  /** Closes every sheet and pushed screen. */
  dismissAll(): void;
}

export type TaskRef = Pick<Task, "id" | "title"> & Partial<Task>;
export type ChatRef = Pick<Chat, "id" | "title"> & Partial<Chat>;
/** Where to land in a chat. */
export interface ChatFocus {
  /** The row to land on. The chat screen receives it unchanged. */
  jump?: ChatTranscriptJumpTarget;
  artifactId?: string;
  threadId?: string;
}

export interface Screen {
  /** The bar's title until the screen sets its own with `useBar`. */
  title: string;
  /**
   * Draws the screen. It keeps the values it was made with, so pass ids and
   * read anything that changes from inside the component it returns.
   */
  render: () => ReactNode;
  /**
   * Draws without a connected computer too, so `useStage` may throw in it.
   * Every other screen waits for the computer.
   */
  offline?: boolean;
  /** Runs once when the screen is gone, however it left. */
  onClose?: () => void;
}

/**
 * - `half`: opens at half height, drags up to full.
 * - `full`: full height.
 * - `fit`: as tall as its content. It has no second level, so it cannot `push`.
 * - numbers: heights as fractions of the screen, ascending.
 */
export type Detents = "half" | "full" | "fit" | readonly number[];

export interface SheetScreen extends Screen {
  detents: Detents;
  /** Hides the bar with its title and close button. */
  bare?: boolean;
  /** Keeps a swipe or a tap outside from closing it, as with unsaved text. */
  locked?: boolean;
}

export const NavigatorContext = createContext<Navigator | null>(null);
export function useNavigator(): Navigator {
  const value = use(NavigatorContext);
  if (!value)
    throw new Error("useNavigator needs the signed-in app around it.");
  return value;
}

/** What the app is showing now. */
export interface Stage {
  computer: ComputerClient;
  hostId: string;
  task: Task | null;
  chat: Chat | null;
  /** This task's recently opened chats, newest first, the open one included. */
  recent: readonly Chat[];
  /** Something waits on the person, which the drawer button marks. */
  attention: boolean;
}
export const StageContext = createContext<Stage | null>(null);
export function useStage(): Stage {
  const value = use(StageContext);
  if (!value) throw new Error("useStage needs the signed-in app around it.");
  return value;
}
