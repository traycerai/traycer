import { useEffect, useEffectEvent } from "react";
import {
  startUnaskedLeave,
  type UnaskedBotLeave,
} from "@/stores/task-bots/unasked-bot-leave-store";

/** How long a press with no window waits for what it wants to know. */
const UNASKED_WAIT_MS = 10_000;
/** Past this, a press whose task was closed meanwhile is no longer meant. */
const UNASKED_EXPIRES_MS = 60_000;

/**
 * Stands where a skipped window would, and draws nothing. It confirms once:
 * when `ready`, or when the wait is over.
 */
export function ConfirmUnasked(props: {
  readonly leave: UnaskedBotLeave;
  readonly ready: boolean;
  readonly onConfirm: () => void;
  /** The press came too late to be carried out. */
  readonly onExpired: () => void;
}): null {
  const { ready, leave } = props;
  const { id, pressedAt } = leave;
  const act = useEffectEvent(() => {
    if (!startUnaskedLeave(id)) return;
    if (Date.now() - pressedAt > UNASKED_EXPIRES_MS) props.onExpired();
    else props.onConfirm();
  });
  useEffect(() => {
    if (ready) {
      act();
      return undefined;
    }
    const left = pressedAt + UNASKED_WAIT_MS - Date.now();
    const timer = window.setTimeout(() => act(), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [ready, pressedAt]);
  return null;
}
