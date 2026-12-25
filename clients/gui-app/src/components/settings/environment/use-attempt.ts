import { useState } from "react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  attemptPhase,
  attemptStatus,
  type AttemptPhase,
} from "./connector-attempt-status";
import type { ConnectorTone } from "./connector-list-row";
import type { ReturnView } from "./connector-return-broker";

/** An open attempt as it is drawn, in a row of the list or in a card. */
export interface OpenAttempt {
  readonly view: ReturnView;
  /** The service's short name, for the lines. */
  readonly name: string;
  readonly phase: Exclude<AttemptPhase, "failed">;
  readonly status: { readonly tone: ConnectorTone; readonly line: string };
  /** The return code is being typed, in place of the actions. */
  readonly entering: boolean;
  readonly enterCode: () => void;
  readonly back: () => void;
}

/** Null for an attempt that failed. */
export function useAttempt(view: ReturnView, name: string): OpenAttempt | null {
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const phase = attemptPhase(view);
  if (phase === "failed") return null;
  return {
    view,
    name,
    phase,
    status: attemptStatus(view, phase, name, COPY.waiting(name)),
    entering: typing === view.phase && phase === "waiting",
    enterCode: () => setTyping(view.phase),
    back: () => setTyping(null),
  };
}
