import { create } from "zustand";

export interface BotSettingsAnchorLease {
  readonly present: () => () => void;
  readonly close: () => void;
}

function anchorLease(release: (() => void) | null): BotSettingsAnchorLease {
  let pending = 0;
  let closed = false;
  let released = false;
  const releaseIfDone = (): void => {
    if (!closed || pending > 0 || released) return;
    released = true;
    release?.();
  };
  return {
    present: () => {
      pending += 1;
      let completed = false;
      return () => {
        if (completed) return;
        completed = true;
        pending -= 1;
        releaseIfDone();
      };
    },
    close: () => {
      closed = true;
      releaseIfDone();
    },
  };
}

/**
 * What the task surface draws for the bot: its settings, or one of the
 * confirms its settings open, opened alone from the bot's row menu.
 */
export type BotSettingsView = "settings" | "archive" | "delete";

/** The bot whose settings are open, and the task it is in. */
export interface BotSettingsTarget {
  readonly taskId: string;
  readonly botChatId: string;
  readonly view: BotSettingsView;
  readonly initialTab?: "triggers";
  /** The control that opened the settings, which closing returns focus to. */
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly opening: number;
}

interface BotSettingsDialogState {
  readonly target: BotSettingsTarget | null;
}

/**
 * Which bot's settings dialog is open. One per window: the task surface
 * showing `taskId` draws it.
 */
export const useBotSettingsDialogStore = create<BotSettingsDialogState>()(
  () => ({ target: null }),
);

let nextSettingsOpening = 0;

export function openBotSettings(
  taskId: string,
  botChatId: string,
  opener: HTMLElement | null,
  releaseAnchor: (() => void) | null,
): void {
  openBotView({ taskId, botChatId, view: "settings", opener, releaseAnchor });
}

export function openBotTriggers(
  taskId: string,
  botChatId: string,
  opener: HTMLElement,
): void {
  if (useBotSettingsDialogStore.getState().target !== null) return;
  openBotView({
    taskId,
    botChatId,
    view: "settings",
    initialTab: "triggers",
    opener,
    releaseAnchor: null,
  });
}

/** An opening of the bot's settings, or of one of their confirms alone. */
interface BotViewRequest {
  readonly taskId: string;
  readonly botChatId: string;
  readonly view: BotSettingsView;
  readonly initialTab?: "triggers";
  /** The control that opened it, which closing returns focus to. */
  readonly opener: HTMLElement | null;
  /** Called once the opening has closed and given focus back. */
  readonly releaseAnchor: (() => void) | null;
}

/** Archive bot's or Delete bot's confirm, without the settings around it. */
export function openBotConfirm(
  request: BotViewRequest & { readonly view: "archive" | "delete" },
): void {
  openBotView(request);
}

function openBotView(request: BotViewRequest): void {
  const { taskId, botChatId, view, opener, releaseAnchor } = request;
  const previous = useBotSettingsDialogStore.getState().target;
  previous?.anchor.close();
  nextSettingsOpening += 1;
  useBotSettingsDialogStore.setState({
    target: {
      taskId,
      botChatId,
      view,
      ...(request.initialTab === undefined
        ? {}
        : { initialTab: request.initialTab }),
      opener,
      anchor: anchorLease(releaseAnchor),
      opening: nextSettingsOpening,
    },
  });
}

export function closeBotSettings(): void {
  useBotSettingsDialogStore.getState().target?.anchor.close();
  useBotSettingsDialogStore.setState({ target: null });
}
