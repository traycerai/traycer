import { useState } from "react";
import { isWebApp } from "@/lib/mobile-app";
import { attemptPhase } from "./connector-attempt-status";
import type { ReturnView } from "./connector-return-broker";

/**
 * Whether a waiting attempt's code box is open, and the ways in and out of it.
 *
 * A browser tab gets no return from the operating system, so on the website
 * typing the code is the only way to finish: the box is open for as long as the
 * attempt waits. Everywhere else the person asks for it.
 */
export function useCodeEntry(view: ReturnView | null): {
  readonly byCodeOnly: boolean;
  /** The person asked for the box, which then stands in for the buttons. */
  readonly asked: boolean;
  readonly entering: boolean;
  /** `null` where the box is already open. */
  readonly enterCode: (() => void) | null;
  /** `null` where there is nothing to go back to. */
  readonly back: (() => void) | null;
} {
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const waiting = view !== null && attemptPhase(view) === "waiting";
  const byCodeOnly = waiting && isWebApp();
  const asked = waiting && typing === view.phase;
  return {
    byCodeOnly,
    asked,
    entering: byCodeOnly || asked,
    enterCode: byCodeOnly ? null : () => setTyping(view?.phase ?? null),
    back: byCodeOnly ? null : () => setTyping(null),
  };
}
