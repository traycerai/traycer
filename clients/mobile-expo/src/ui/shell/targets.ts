import type { Section } from "../settings/sections";
import type { ChatFocus } from "./navigator";

/** Where a link or a tapped notification leads. */
export type AppTarget =
  | {
      kind: "chat";
      taskId: string;
      title: string | null;
      /** Null opens the task where this phone left it. */
      chatId: string | null;
      focus: ChatFocus | null;
    }
  | { kind: "notifications" }
  | { kind: "settings"; section: Section | null };

let waiting: AppTarget | null = null;
let open: ((target: AppTarget) => void) | null = null;

/**
 * Goes there, or keeps the newest target until the signed-in app is up. A
 * target that can't be routed is `{ kind: "notifications" }`.
 */
export function openTarget(target: AppTarget) {
  if (open) open(target);
  else waiting = target;
}

export function receiveTargets(listener: (target: AppTarget) => void) {
  open = listener;
  const first = waiting;
  waiting = null;
  if (first) listener(first);
  return () => {
    if (open === listener) open = null;
  };
}
/** A target waiting from another account must not open in the next one. */
export function dropTargets() {
  waiting = null;
}
