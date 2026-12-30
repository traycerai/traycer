import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  attemptPhase,
  attemptStatus,
  type AttemptPhase,
} from "./connector-attempt-status";
import type { ConnectorTone } from "./connector-list-row";
import type { ReturnView } from "./connector-return-broker";
import { useCodeEntry } from "./use-code-entry";

/** An open attempt as it is drawn, in a row of the list or in a card. */
export interface OpenAttempt {
  readonly view: ReturnView;
  /** The service's short name, for the lines. */
  readonly name: string;
  readonly phase: Exclude<AttemptPhase, "failed">;
  readonly status: { readonly tone: ConnectorTone; readonly line: string };
  /** The person asked to type the return code, in place of the actions. */
  readonly asked: boolean;
  /** The box for the return code is open. */
  readonly entering: boolean;
  /** `null` where the box is already open. */
  readonly enterCode: (() => void) | null;
  /** `null` where there is nothing to go back to. */
  readonly back: (() => void) | null;
}

/** Null for an attempt that failed. */
export function useAttempt(view: ReturnView, name: string): OpenAttempt | null {
  const { byCodeOnly, asked, entering, enterCode, back } = useCodeEntry(view);
  const phase = attemptPhase(view);
  if (phase === "failed") return null;
  return {
    view,
    name,
    phase,
    status: attemptStatus(
      view,
      phase,
      name,
      byCodeOnly ? COPY.typeReturnCode(name) : COPY.waiting(name),
    ),
    asked,
    entering,
    enterCode,
    back,
  };
}
