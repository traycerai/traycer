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

/** The bot whose settings are open, and the task it is in. */
export interface BotSettingsTarget {
  readonly taskId: string;
  readonly botChatId: string;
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
  const previous = useBotSettingsDialogStore.getState().target;
  previous?.anchor.close();
  nextSettingsOpening += 1;
  useBotSettingsDialogStore.setState({
    target: {
      taskId,
      botChatId,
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
